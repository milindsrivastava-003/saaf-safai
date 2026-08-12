import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';
import type { MediaInfo } from '../models/MediaInfo';
import { decodeAndAnalyze } from './hashing';
import { getCached, putCached } from './hashCache';
import { withTimeout } from '../utils/withTimeout';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm']);

function nameOf(uri: string): string {
  return decodeURIComponent(uri.split('/').pop() ?? '');
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.substring(dot).toLowerCase();
}

function isVideoUri(uri: string): boolean {
  return VIDEO_EXT.has(extensionOf(nameOf(uri)));
}

function isImageUri(uri: string): boolean {
  return IMAGE_EXT.has(extensionOf(nameOf(uri)));
}

/** Lets the user pick an arbitrary folder via Android's Storage Access
 * Framework — the mobile equivalent of file_picker's directory picker from
 * the Flutter app. Returns null if the user cancels. Useful for
 * WhatsApp/Downloads-type folders MediaStore may not surface the same way. */
export async function pickFolder(): Promise<string | null> {
  const permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
  if (!permission.granted) return null;
  return permission.directoryUri;
}

/** Recursively lists every image/video file under a SAF directory. Each
 * entry is checked with getInfoAsync to reliably tell files from
 * subdirectories (SAF's readDirectoryAsync doesn't flag this itself). */
async function listMediaFileUris(directoryUri: string): Promise<string[]> {
  const entries = await FileSystem.StorageAccessFramework.readDirectoryAsync(directoryUri);
  const files: string[] = [];

  for (const uri of entries) {
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) continue;

    if (info.isDirectory) {
      files.push(...(await listMediaFileUris(uri)));
      continue;
    }

    const ext = extensionOf(nameOf(uri));
    if (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)) files.push(uri);
  }
  return files;
}

/** Deletes a file picked via the folder scan. SAF content:// URIs need
 * StorageAccessFramework's delete, not a plain filesystem delete. */
export async function deleteFile(uri: string): Promise<boolean> {
  try {
    await FileSystem.StorageAccessFramework.deleteAsync(uri);
    return true;
  } catch {
    return false;
  }
}

export interface FolderScanResult {
  media: MediaInfo[];
  discoveryDurationMs: number;
  indexingDurationMs: number;
  hashFailureCount: number;
  cacheHitCount: number;
}

interface ProcessResult {
  info: MediaInfo | null;
  hashFailed: boolean;
  cacheHit: boolean;
}

/** Placeholder record for a file we could not hash, written to the cache so
 * the next scan skips it instead of paying the same failing cost again. The
 * modified time is part of the cache key, so replacing the file still earns
 * it a fresh attempt. */
function failedInfo(uri: string, size: number, modified: Date, type: 'image' | 'video'): MediaInfo {
  return {
    id: uri,
    filePath: uri,
    type,
    fileSizeBytes: size,
    modified,
    width: 0,
    height: 0,
    durationSeconds: 0,
    dHash: null,
    blurScore: null,
    meanLuminance: null,
  };
}

/** Turns one file URI into a MediaInfo entry (or null if it should be
 * dropped). Checks the on-disk hash cache first; on a miss, images are
 * resized to a thumbnail and videos have a keyframe extracted (both via
 * native-accelerated libraries) before running through the same hashing
 * pipeline — decoding a multi-megapixel/full-length original directly was
 * the slowest part of this path before. */
async function processFile(uri: string): Promise<ProcessResult> {
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || info.isDirectory) return { info: null, hashFailed: false, cacheHit: false };

  const modifiedMs = info.modificationTime ? info.modificationTime * 1000 : Date.now();
  const modified = new Date(modifiedMs);

  const isVideo = isVideoUri(uri);
  const isImage = isImageUri(uri);
  if (!isVideo && !isImage) return { info: null, hashFailed: false, cacheHit: false };

  const cached = await getCached(uri, modifiedMs, uri);
  if (cached) {
    // A cached failure counts as a hit: the previous scan already paid to
    // find out this file can't be hashed, and the modified time hasn't
    // changed. Re-attempting it every scan is what kept warm scans slow.
    return { info: cached.info, hashFailed: cached.failed, cacheHit: true };
  }

  if (isVideo) {
    // No lightweight way to read video resolution via SAF; keyframe hash
    // still gets computed below so perceptual matching works even without
    // it (see grouping.ts).
    let thumbUri: string | null = null;
    try {
      const thumb = await VideoThumbnails.getThumbnailAsync(uri, { time: 1000, quality: 0.5 });
      thumbUri = thumb.uri;
      const analysis = await decodeAndAnalyze(thumbUri);
      const videoInfo: MediaInfo = {
        id: uri,
        filePath: uri,
        type: 'video',
        fileSizeBytes: info.size ?? 0,
        modified,
        width: 0,
        height: 0,
        durationSeconds: 0,
        dHash: analysis?.dHash ?? null,
        blurScore: analysis?.blurScore ?? null,
        meanLuminance: analysis?.meanLuminance ?? null,
      };
      await putCached(videoInfo);
      return { info: videoInfo, hashFailed: false, cacheHit: false };
    } catch (err) {
      console.warn(`[folderScanner] video keyframe extraction failed for ${uri}, using metadata-only:`, err);
      return {
        hashFailed: true,
        cacheHit: false,
        info: {
          id: uri,
          filePath: uri,
          type: 'video',
          fileSizeBytes: info.size ?? 0,
          modified,
          width: 0,
          height: 0,
          durationSeconds: 0,
          dHash: null,
          blurScore: null,
          meanLuminance: null,
        },
      };
    } finally {
      if (thumbUri) await FileSystem.deleteAsync(thumbUri, { idempotent: true }).catch(() => {});
    }
  }

  let resizedUri: string | null = null;
  try {
    const resized = await manipulateAsync(uri, [{ resize: { width: 256 } }], {
      compress: 0.8,
      format: SaveFormat.JPEG,
    });
    resizedUri = resized.uri;

    const analysis = await decodeAndAnalyze(resized.uri);
    if (!analysis) {
      console.warn(`[folderScanner] dropping ${uri} — could not be hashed, see [hashing] warnings above`);
      await putCached(failedInfo(uri, info.size ?? 0, modified, 'image'), true, 'decode produced no hash');
      return { info: null, hashFailed: true, cacheHit: false };
    }

    const imageInfo: MediaInfo = {
      id: uri,
      filePath: uri,
      type: 'image',
      fileSizeBytes: info.size ?? 0,
      modified,
      // Real dimensions, not the (possibly downscaled) thumbnail's —
      // matters for keeper selection in grouping.ts.
      width: analysis.width,
      height: analysis.height,
      durationSeconds: 0,
      dHash: analysis.dHash,
      blurScore: analysis.blurScore,
      meanLuminance: analysis.meanLuminance,
    };
    await putCached(imageInfo);
    return { info: imageInfo, hashFailed: false, cacheHit: false };
  } catch (err) {
    console.error(`[folderScanner] processing failed for ${uri}:`, err);
    await putCached(
      failedInfo(uri, info.size ?? 0, modified, 'image'),
      true,
      err instanceof Error ? err.message : String(err),
    );
    return { info: null, hashFailed: true, cacheHit: false };
  } finally {
    if (resizedUri) await FileSystem.deleteAsync(resizedUri, { idempotent: true }).catch(() => {});
  }
}

/** Scans a picked folder recursively, computing hash/blur/luminance for
 * every image and video. Mirrors the Flutter app's desktop_scanner.dart,
 * adapted to Android's SAF (no direct dart:io-style filesystem walk is
 * available for arbitrary shared-storage folders).
 *
 * Files are processed by a small worker pool rather than one at a time —
 * see galleryScanner.scanDevice for why that's a real speedup here.
 */
export async function scanFolder(
  directoryUri: string,
  onProgress: (done: number, total: number) => void,
  concurrency = 4,
): Promise<FolderScanResult> {
  const discoveryStart = Date.now();
  const fileUris = await listMediaFileUris(directoryUri);
  const discoveryDurationMs = Date.now() - discoveryStart;

  const total = fileUris.length;
  const media: (MediaInfo | null)[] = new Array(total);
  let done = 0;
  let hashFailureCount = 0;
  let cacheHitCount = 0;
  onProgress(0, total);

  console.log(`[folderScanner] found ${total} media files, starting indexing (concurrency=${concurrency})...`);

  const indexingStart = Date.now();
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex++;
      if (i >= fileUris.length) return;

      let result: ProcessResult;
      try {
        result = await withTimeout(processFile(fileUris[i]), 15_000, `processFile ${fileUris[i]}`);
      } catch (err) {
        console.warn(`[folderScanner] ${fileUris[i]} timed out or crashed, skipping:`, err);
        result = { info: null, hashFailed: true, cacheHit: false };
      }

      const { info, hashFailed, cacheHit } = result;
      media[i] = info;
      if (hashFailed) hashFailureCount++;
      if (cacheHit) cacheHitCount++;

      done++;
      onProgress(done, total);
      if (done % 200 === 0 || done === total) {
        const elapsedS = ((Date.now() - indexingStart) / 1000).toFixed(1);
        console.log(`[folderScanner] ${done}/${total} indexed (${elapsedS}s elapsed, ${cacheHitCount} from cache)`);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const indexingDurationMs = Date.now() - indexingStart;
  const results = media.filter((m): m is MediaInfo => m != null);

  console.log(
    `[folderScanner] indexed ${results.length} items in ${indexingDurationMs}ms — ` +
      `${cacheHitCount} from cache, ${hashFailureCount} failed to hash`,
  );

  return { media: results, discoveryDurationMs, indexingDurationMs, hashFailureCount, cacheHitCount };
}
