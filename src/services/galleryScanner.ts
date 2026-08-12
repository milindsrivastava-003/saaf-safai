import * as MediaLibrary from 'expo-media-library/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';
import type { MediaInfo } from '../models/MediaInfo';
import * as permissions from './permissions';
import { decodeAndAnalyze } from './hashing';
import { getCached, putCachedBatch, preloadCache, releaseCache, type CacheWrite } from './hashCache';
import { withTimeout } from '../utils/withTimeout';
import { profiler } from './scanProfiler';

export type GalleryPermission = 'authorized' | 'limited' | 'denied';

/**
 * Thin adapter over the shared permission service.
 *
 * The request logic itself lives in services/permissions so the onboarding
 * flow and the scanner cannot drift apart — previously this file owned its
 * own copy, which is how the app ended up asking for media access with no
 * explanation the moment the user tapped Scan. By the time this runs the
 * permission has normally already been granted during onboarding, so it is
 * a no-op; it stays as a fallback for users who skipped onboarding or
 * revoked access afterwards.
 */
export async function requestGalleryPermission(): Promise<GalleryPermission> {
  const state = await permissions.requestMediaPermission();
  if (state === 'limited') return 'limited';
  return state === 'granted' ? 'authorized' : 'denied';
}

export function openAppSettings(): Promise<void> {
  return permissions.openAppSettings();
}

/** Android 14+ / iOS 14+ "limited access" picker — lets the user add more
 * selected photos without granting full-library access. */
export function presentLimitedAccessPicker(): Promise<void> {
  return permissions.presentLimitedPicker();
}

/**
 * Per-asset outcome. Every asset lands in exactly one of these and the scan
 * continues regardless — one malformed file must never be able to stop the
 * other thousands from being indexed.
 *
 *  indexed — hashed successfully (or reused a successful cache entry)
 *  failed  — we tried and could not produce a hash (decode failure, etc.)
 *  skipped — we deliberately did not try (timed out, or a previous scan
 *            already established it cannot be hashed)
 */
export type AssetOutcome = 'indexed' | 'failed' | 'skipped';

export interface AssetFailure {
  id: string;
  filename: string;
  outcome: Exclude<AssetOutcome, 'indexed'>;
  reason: string;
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

  indexedCount: number;
  failedCount: number;
  skippedCount: number;
  /** Bounded sample of what went wrong, for diagnosing a bad scan without
   * needing a logcat capture. Capped so a pathological library can't turn
   * this into a memory problem of its own. */
  failures: AssetFailure[];
}

const MAX_RECORDED_FAILURES = 200;

/** How many cache rows to accumulate before flushing them in one
 * transaction. Large enough that per-commit overhead is amortised to
 * insignificance, small enough that a scan interrupted midway (app killed,
 * user backgrounds it) loses at most this many assets' worth of work and
 * has to redo them next time. */
const CACHE_FLUSH_BATCH = 200;

/** Progress is reported to the UI at most this often. The store `set` it
 * drives causes a React render, and doing that once per asset meant
 * thousands of renders competing with the scan for the JS thread. Time-based
 * throttling keeps the bar smooth (60fps is 16ms; 100ms is four updates a
 * second, which reads as continuous) at a fraction of the cost. The final
 * update is always forced through so the bar cannot end short of total. */
const PROGRESS_THROTTLE_MS = 100;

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
  outcome: AssetOutcome;
  reason: string | null;
  cacheHit: boolean;
  /** Whether this result still needs persisting. False for cache hits —
   * rewriting a row we just read would double the cache's write volume for
   * no benefit. */
  needsCacheWrite: boolean;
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
      const thumb = await profiler.time('thumbnailVideo', () =>
        VideoThumbnails.getThumbnailAsync(filePath, { time: 1000, quality: 0.5 }),
      );
      thumbUri = thumb.uri;
    } else {
      try {
        const resized = await profiler.time('thumbnailImage', () =>
          manipulateAsync(filePath, [{ resize: { width: 256 } }], {
            compress: 0.8,
            format: SaveFormat.JPEG,
          }),
        );
        thumbUri = resized.uri;
      } catch {
        // Android BitmapFactory can't load this file (unusual PNG — transparent,
        // 32-bit RGBA, indexed color, etc.). Skia has its own decoder and can
        // often handle what BitmapFactory rejects.
        //
        // This used to decode at FULL resolution, which made the rarest files
        // also the most expensive ones — ~48MB of pixels and ~75ms of
        // uninterruptible JS math for a 12MP source, times the whole worker
        // pool. decodeAndAnalyze now always reads back downscaled, so this
        // fallback costs about the same as the fast path above.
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
  if (result.needsCacheWrite) {
    await putCachedBatch([
      { info: result.info, failed: result.outcome !== 'indexed', failReason: result.reason },
    ]);
  }
  return result.outcome === 'indexed' ? result.info : null;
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
      const info = await profiler.time('pathResolve', () => MediaLibrary.getAssetInfoAsync(asset));
      filePath = info.localUri ?? filePath;
    } catch (err) {
      console.warn(`[galleryScanner] getAssetInfoAsync failed for ${asset.id} (${asset.filename}):`, err);
    }
  }

  const cached = await profiler.time('cacheRead', () =>
    getCached(asset.id, asset.modificationTime, filePath),
  );
  if (cached) {
    // A cached *failure* is just as valuable as a cached success: it means
    // a previous scan already paid the (expensive) cost of discovering this
    // file can't be hashed, and nothing about the file has changed since.
    return {
      info: cached.info,
      outcome: cached.failed ? 'skipped' : 'indexed',
      reason: cached.failed ? (cached.failReason ?? 'previously failed to hash') : null,
      cacheHit: true,
      needsCacheWrite: false,
    };
  }

  let fileSizeBytes = 0;
  let dHash: bigint | null = null;
  let blurScore: number | null = null;
  let meanLuminance: number | null = null;
  let outcome: AssetOutcome = 'indexed';
  let reason: string | null = null;

  try {
    if (filePath) {
      const stat = await profiler.time('stat', () => FileSystem.getInfoAsync(filePath as string));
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
      if (dHash == null) {
        outcome = 'failed';
        reason = 'decode produced no hash';
      }
    } catch (err) {
      outcome = 'failed';
      reason = err instanceof Error ? err.message : String(err);
      console.warn(`[galleryScanner] hashing failed for ${asset.id} (${asset.filename}):`, err);
    }
  } else if (!filePath) {
    outcome = 'skipped';
    reason = 'no resolvable file path';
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

  // Note: caller persists this (batched). Failures are persisted too — see
  // the header comment in hashCache for why that is what makes rescans fast.
  return { info, outcome, reason, cacheHit: false, needsCacheWrite: true };
}

/** Scans the full device media library (photos + videos). Both photos and
 * videos are hashed via a small thumbnail/keyframe (native-accelerated),
 * cached on disk keyed by id+modified time so unchanged items skip
 * re-hashing entirely on the next scan, and processed by a small worker
 * pool rather than one at a time — most of the work is waiting on native
 * I/O (resize/extract, decode, file stat), so running several concurrently
 * overlaps that waiting instead of serializing it.
 */
export const GALLERY_SCAN_CONCURRENCY = 6;

export async function scanDevice(
  onProgress: (done: number, total: number) => void,
  concurrency = GALLERY_SCAN_CONCURRENCY,
): Promise<GalleryScanResult> {
  profiler.beginScan(concurrency);

  const discoveryStart = Date.now();
  // Discovery and cache preload are independent, so overlap them rather
  // than paying for both in series.
  const [assets, cachedRowCount] = await Promise.all([
    profiler.time('discovery', listAllAssets),
    profiler.time('cachePreload', preloadCache),
  ]);
  const discoveryDurationMs = Date.now() - discoveryStart;
  console.log(`[galleryScanner] preloaded ${cachedRowCount} cache rows`);

  const total = assets.length;
  const media: MediaInfo[] = new Array(total);
  const assetsById = new Map<string, MediaLibrary.Asset>();
  let done = 0;
  let cacheHitCount = 0;
  let indexedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  const failures: AssetFailure[] = [];
  onProgress(0, total);

  console.log(`[galleryScanner] found ${total} assets, starting indexing (concurrency=${concurrency})...`);

  const indexingStart = Date.now();
  let nextIndex = 0;
  let lastProgressAt = 0;

  // Cache writes are accumulated here and flushed in batches rather than
  // one transaction per asset. Shared across workers deliberately — the
  // batch fills faster with all workers contributing, and JS's single
  // thread means no locking is needed around it.
  let pending: CacheWrite[] = [];

  async function flushPending(): Promise<void> {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    await profiler.time('cacheWrite', () => putCachedBatch(batch));
  }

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
        const reason = err instanceof Error ? err.message : String(err);
        console.warn(`[galleryScanner] ${asset.id} (${asset.filename}) timed out or crashed, skipping:`, err);
        result = {
          outcome: 'skipped',
          reason,
          cacheHit: false,
          // Persist the timeout so the next scan doesn't spend another 15s
          // rediscovering that this asset stalls. Keyed on modified time, so
          // if the file is ever replaced it gets a fresh attempt.
          needsCacheWrite: true,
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

      const { info, outcome, reason, cacheHit, needsCacheWrite } = result;
      media[i] = info;
      if (cacheHit) cacheHitCount++;

      if (outcome === 'indexed') indexedCount++;
      else if (outcome === 'failed') failedCount++;
      else skippedCount++;

      if (outcome !== 'indexed' && failures.length < MAX_RECORDED_FAILURES) {
        failures.push({
          id: asset.id,
          filename: asset.filename,
          outcome,
          reason: reason ?? 'unknown',
        });
      }

      if (needsCacheWrite) {
        pending.push({ info, failed: outcome !== 'indexed', failReason: reason });
        if (pending.length >= CACHE_FLUSH_BATCH) await flushPending();
      }

      done++;

      // Throttled so the scan isn't competing with thousands of React
      // renders, but the final tick always goes through — the progress bar
      // must be able to reach total, and the previous unthrottled version
      // could leave the last paint stale behind a busy JS thread.
      const now = Date.now();
      if (done === total || now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
        lastProgressAt = now;
        onProgress(done, total);
      }

      if (done % 200 === 0 || done === total) {
        const elapsedS = ((now - indexingStart) / 1000).toFixed(1);
        console.log(`[galleryScanner] ${done}/${total} indexed (${elapsedS}s elapsed, ${cacheHitCount} from cache)`);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));

  // allSettled, not all: `all` rejects on the first worker to throw and
  // leaves the rest running detached, so a single unexpected error anywhere
  // in the pool would abandon the scan with the UI frozen mid-progress.
  // Every worker is now allowed to finish, and any that did throw is
  // surfaced rather than silently discarded.
  const settled = await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  for (const s of settled) {
    if (s.status === 'rejected') {
      console.error('[galleryScanner] a worker crashed (remaining assets were still processed):', s.reason);
    }
  }

  await flushPending();
  // The in-memory mirror is only valid for the scan that loaded it — drop it
  // so later single-asset lookups read fresh rows and it doesn't hold memory.
  releaseCache();

  // A worker that died early can leave holes in the array; fill them so
  // downstream code never sees `undefined` where a MediaInfo is expected.
  for (let i = 0; i < total; i++) {
    if (media[i]) continue;
    const asset = assets[i];
    skippedCount++;
    media[i] = {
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
    };
  }

  onProgress(total, total);

  const indexingDurationMs = Date.now() - indexingStart;
  profiler.endScan();

  const hashFailureCount = failedCount + skippedCount;

  console.log(
    `[galleryScanner] ${total} discovered, ${indexedCount} indexed, ` +
      `${skippedCount} skipped, ${failedCount} failed in ${indexingDurationMs}ms ` +
      `(${cacheHitCount} from cache)`,
  );
  if (failures.length > 0) {
    const bySample = failures.slice(0, 10).map((f) => `${f.filename}: ${f.outcome} — ${f.reason}`);
    console.log(`[galleryScanner] first failures:\n  ${bySample.join('\n  ')}`);
  }
  console.log(profiler.report());

  return {
    media,
    assetsById,
    discoveryDurationMs,
    indexingDurationMs,
    hashFailureCount,
    cacheHitCount,
    indexedCount,
    failedCount,
    skippedCount,
    failures,
  };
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
