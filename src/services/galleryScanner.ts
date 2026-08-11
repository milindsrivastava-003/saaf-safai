import * as MediaLibrary from 'expo-media-library/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { Linking } from 'react-native';
import type { MediaInfo } from '../models/MediaInfo';
import { decodeAndAnalyze } from './hashing';
import { getCached, putCached } from './hashCache';
import { withTimeout } from '../utils/withTimeout';

export type GalleryPermission = 'authorized' | 'limited' | 'denied';

function mapPermission(response: MediaLibrary.PermissionResponse): GalleryPermission {
  if (response.accessPrivileges === 'limited') return 'limited';
  if (response.granted || response.accessPrivileges === 'all') return 'authorized';
  return 'denied';
}

export async function requestGalleryPermission(): Promise<GalleryPermission> {
  const response = await MediaLibrary.requestPermissionsAsync();
  return mapPermission(response);
}

export function openAppSettings(): Promise<void> {
  return Linking.openSettings();
}

/** Android 14+ / iOS 14+ "limited access" picker — lets the user add more
 * selected photos without granting full-library access. */
export function presentLimitedAccessPicker(): Promise<void> {
  return MediaLibrary.presentPermissionsPickerAsync();
}

export interface GalleryScanResult {
  media: MediaInfo[];
  assetsById: Map<string, MediaLibrary.Asset>;
  discoveryDurationMs: number;
  indexingDurationMs: number;
  /** Photos/videos that were listed but could not be hashed (decode
   * failure, unreadable file, etc.) — a high count here is why duplicate
   * detection finds little/nothing: see the [hashing]/[galleryScanner]
   * console warnings for why each one failed. */
  hashFailureCount: number;
  /** How many items were skipped re-hashing because an unchanged cached
   * result was reused — purely informational, shown to confirm caching
   * is actually helping on repeat scans. */
  cacheHitCount: number;
}

async function listAllAssets(): Promise<MediaLibrary.Asset[]> {
  const pageSize = 200;
  const all: MediaLibrary.Asset[] = [];
  let after: string | undefined;

  for (;;) {
    const page = await MediaLibrary.getAssetsAsync({
      mediaType: ['photo', 'video'],
      first: pageSize,
      after,
      sortBy: ['creationTime'],
    });
    all.push(...page.assets);
    if (!page.hasNextPage || page.assets.length === 0) break;
    after = page.endCursor;
  }
  return all;
}

interface ProcessResult {
  info: MediaInfo;
  hashFailed: boolean;
  cacheHit: boolean;
}

/** Runs a photo (resized thumbnail) or video (extracted keyframe) through
 * the shared dHash/blur/luminance pipeline. Both produce a plain JPEG in
 * the end, so from here on they're identical — this is what lets videos
 * get real perceptual duplicate detection instead of metadata-only
 * matching. The intermediate file is always cleaned up after use. */
async function hashViaThumbnail(
  filePath: string,
  isVideo: boolean,
): Promise<{ dHash: bigint | null; blurScore: number | null; meanLuminance: number | null }> {
  let thumbUri: string | null = null;
  try {
    if (isVideo) {
      const thumb = await VideoThumbnails.getThumbnailAsync(filePath, { time: 1000, quality: 0.5 });
      thumbUri = thumb.uri;
    } else {
      try {
        const resized = await manipulateAsync(filePath, [{ resize: { width: 256 } }], {
          compress: 0.8,
          format: SaveFormat.JPEG,
        });
        thumbUri = resized.uri;
      } catch {
        // Android BitmapFactory can't load this file (unusual PNG — transparent,
        // 32-bit RGBA, indexed color, etc.). Skia has its own decoder and can
        // often handle what BitmapFactory rejects — decode at full res directly.
        const analysis = await decodeAndAnalyze(filePath);
        return analysis
          ? { dHash: analysis.dHash, blurScore: analysis.blurScore, meanLuminance: analysis.meanLuminance }
          : { dHash: null, blurScore: null, meanLuminance: null };
      }
    }

    const analysis = await decodeAndAnalyze(thumbUri);
    if (!analysis) return { dHash: null, blurScore: null, meanLuminance: null };
    return { dHash: analysis.dHash, blurScore: analysis.blurScore, meanLuminance: analysis.meanLuminance };
  } finally {
    if (thumbUri) await FileSystem.deleteAsync(thumbUri, { idempotent: true }).catch(() => {});
  }
}

/** Everything needed to turn one asset into a MediaInfo entry: check the
 * on-disk cache first (skips all native work on a hit), otherwise resolve
 * a usable file path, stat its size, and hash it via a thumbnail/keyframe.
 * Pulled out of scanDevice so it can be run concurrently across a worker
 * pool instead of one asset at a time. */
export async function processSingleAsset(asset: MediaLibrary.Asset): Promise<MediaInfo | null> {
  const result = await processAsset(asset);
  return result.hashFailed ? null : result.info;
}

async function processAsset(asset: MediaLibrary.Asset): Promise<ProcessResult> {
  // `asset.uri` is already a usable `file://` path on Android — use it
  // directly and avoid getAssetInfoAsync there entirely. That call pulls
  // full EXIF (incl. GPS) via ExifInterface even though we never read
  // location data from it, and *throws* the whole call (not just omits
  // the field) if ACCESS_MEDIA_LOCATION isn't granted — which previously
  // aborted file-size stat AND hashing for every single HEIC/JPEG photo.
  // iOS's `ph://` URIs genuinely need resolving to a real file path, so
  // still fall back to getAssetInfoAsync there, isolated in its own
  // try/catch so a failure only loses the path, not the whole asset.
  let filePath: string | null = asset.uri;
  if (filePath?.startsWith('ph://')) {
    try {
      const info = await MediaLibrary.getAssetInfoAsync(asset);
      filePath = info.localUri ?? filePath;
    } catch (err) {
      console.warn(`[galleryScanner] getAssetInfoAsync failed for ${asset.id} (${asset.filename}):`, err);
    }
  }

  const cached = await getCached(asset.id, asset.modificationTime, filePath);
  if (cached) {
    return { info: cached, hashFailed: false, cacheHit: true };
  }

  let fileSizeBytes = 0;
  let dHash: bigint | null = null;
  let blurScore: number | null = null;
  let meanLuminance: number | null = null;
  let hashFailed = false;

  try {
    if (filePath) {
      const stat = await FileSystem.getInfoAsync(filePath);
      if (stat.exists && !stat.isDirectory) fileSizeBytes = stat.size ?? 0;
    }
  } catch (err) {
    console.warn(`[galleryScanner] getInfoAsync failed for ${asset.id} (${asset.filename}):`, err);
  }

  if (filePath && (asset.mediaType === 'photo' || asset.mediaType === 'video')) {
    try {
      const result = await hashViaThumbnail(filePath, asset.mediaType === 'video');
      dHash = result.dHash;
      blurScore = result.blurScore;
      meanLuminance = result.meanLuminance;
      if (dHash == null) hashFailed = true;
    } catch (err) {
      hashFailed = true;
      console.warn(`[galleryScanner] hashing failed for ${asset.id} (${asset.filename}):`, err);
    }
  }

  const info: MediaInfo = {
    id: asset.id,
    filePath,
    type: asset.mediaType === 'video' ? 'video' : 'image',
    fileSizeBytes,
    modified: new Date(asset.modificationTime),
    width: asset.width,
    height: asset.height,
    durationSeconds: Math.round(asset.duration ?? 0),
    dHash,
    blurScore,
    meanLuminance,
  };

  if (!hashFailed) await putCached(info);

  return { info, hashFailed, cacheHit: false };
}

/** Scans the full device media library (photos + videos). Both photos and
 * videos are hashed via a small thumbnail/keyframe (native-accelerated),
 * cached on disk keyed by id+modified time so unchanged items skip
 * re-hashing entirely on the next scan, and processed by a small worker
 * pool rather than one at a time — most of the work is waiting on native
 * I/O (resize/extract, decode, file stat), so running several concurrently
 * overlaps that waiting instead of serializing it.
 */
export async function scanDevice(
  onProgress: (done: number, total: number) => void,
  concurrency = 6,
): Promise<GalleryScanResult> {
  const discoveryStart = Date.now();
  const assets = await listAllAssets();
  const discoveryDurationMs = Date.now() - discoveryStart;

  const total = assets.length;
  const media: MediaInfo[] = new Array(total);
  const assetsById = new Map<string, MediaLibrary.Asset>();
  let done = 0;
  let hashFailureCount = 0;
  let cacheHitCount = 0;
  onProgress(0, total);

  console.log(`[galleryScanner] found ${total} assets, starting indexing (concurrency=${concurrency})...`);

  const indexingStart = Date.now();
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex++;
      if (i >= assets.length) return;

      const asset = assets[i];
      assetsById.set(asset.id, asset);

      let result: ProcessResult;
      try {
        result = await withTimeout(processAsset(asset), 15_000, `processAsset ${asset.id}`);
      } catch (err) {
        console.warn(`[galleryScanner] ${asset.id} (${asset.filename}) timed out or crashed, skipping:`, err);
        result = {
          hashFailed: true,
          cacheHit: false,
          info: {
            id: asset.id,
            filePath: asset.uri,
            type: asset.mediaType === 'video' ? 'video' : 'image',
            fileSizeBytes: 0,
            modified: new Date(asset.modificationTime),
            width: asset.width,
            height: asset.height,
            durationSeconds: Math.round(asset.duration ?? 0),
            dHash: null,
            blurScore: null,
            meanLuminance: null,
          },
        };
      }

      const { info, hashFailed, cacheHit } = result;
      media[i] = info;
      if (hashFailed) hashFailureCount++;
      if (cacheHit) cacheHitCount++;

      done++;
      onProgress(done, total);
      if (done % 200 === 0 || done === total) {
        const elapsedS = ((Date.now() - indexingStart) / 1000).toFixed(1);
        console.log(`[galleryScanner] ${done}/${total} indexed (${elapsedS}s elapsed, ${cacheHitCount} from cache)`);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const indexingDurationMs = Date.now() - indexingStart;

  console.log(
    `[galleryScanner] indexed ${media.length} items in ${indexingDurationMs}ms — ` +
      `${cacheHitCount} from cache, ${hashFailureCount} failed to hash` +
      (hashFailureCount > 0 ? ' (see [hashing]/[galleryScanner] warnings above for why)' : ''),
  );

  return { media, assetsById, discoveryDurationMs, indexingDurationMs, hashFailureCount, cacheHitCount };
}

/**
 * Deletes assets via the OS-level flow (triggers Android's scoped-storage
 * confirmation dialog) — required because plain file deletion fails for
 * MediaStore-owned files outside the app's own storage.
 *
 * Note: unlike photo_manager's per-id result, expo-media-library's
 * deleteAssetsAsync returns a single boolean for the whole batch, so
 * success/failure here is all-or-nothing for the ids passed in — not
 * per-item granular like the Flutter version was. This is a genuine API
 * difference between the two libraries, not a bug.
 */
export async function deleteAssets(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const success = await MediaLibrary.deleteAssetsAsync(ids);
  return success ? ids : [];
}
