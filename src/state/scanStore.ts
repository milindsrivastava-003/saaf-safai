import { create } from 'zustand';
import type * as MediaLibrary from 'expo-media-library/legacy';
import type { MediaInfo } from '../models/MediaInfo';
import { isBlurry } from '../models/MediaInfo';
import { ScanMetrics } from '../models/ScanMetrics';
import { DuplicateGroup, groupDuplicates } from '../services/grouping';
import * as gallery from '../services/galleryScanner';
import * as folder from '../services/folderScanner';
import { removeCached } from '../services/hashCache';
import { removeEmbeddings } from '../services/ai/embeddingCache';
import { profiler } from '../services/scanProfiler';
import { GALLERY_SCAN_CONCURRENCY } from '../services/galleryScanner';
import {
  startBackgroundScan,
  updateBackgroundScanProgress,
  stopBackgroundScan,
  notifyScanComplete,
} from '../services/backgroundScan';
import { formatBytes } from '../utils/format';
import { getStorageSnapshot } from '../services/deviceStorage';
import { Dimensions } from 'react-native';
import { runAiEnhancement } from '../services/ai/aiEnhancement';
import { getLoadedVariant } from '../services/ai/embeddingEngine';
import type { CandidateReason } from '../services/ai/candidateSelection';

export interface ReviewItem {
  photo: MediaInfo;
  keeper: MediaInfo;
  groupNumber: number;
  totalGroups: number;
}

/** Status of the post-scan on-device AI pass. Separate from ScanPhase so the
 * UI can show a finished scan while enhancement is still running. */
export type AiPhase = 'idle' | 'running' | 'done' | 'unavailable';

export type ScanPhase =
  | 'idle'
  | 'requestingPermission'
  | 'permissionDenied'
  | 'permissionLimited'
  | 'scanning'
  | 'done';

interface ScanStoreState {
  phase: ScanPhase;
  progressDone: number;
  progressTotal: number;

  allMedia: MediaInfo[];
  groups: DuplicateGroup[];
  blurryOutsideGroups: MediaInfo[];
  assetsById: Map<string, MediaLibrary.Asset>;

  reviewQueue: ReviewItem[];
  reviewCursor: number;
  trash: MediaInfo[];

  /** Every photo the user has already keep/delete'd this session. Survives
   * queue rebuilds so a library change mid-review can't re-present a
   * decision the user already made. Cleared only by `reset()`. */
  decidedIds: Set<string>;

  lastDeletedCount: number;
  lastFreedBytes: number;

  metrics: ScanMetrics;

  /** Master switch for the on-device AI layer. When false nothing is loaded
   * and no inference runs — the app behaves exactly as it did before AI. */
  aiEnabled: boolean;
  aiPhase: AiPhase;
  aiProgressDone: number;
  aiProgressTotal: number;
  /** Why each asset was picked as an AI candidate, for honest UI copy. */
  aiReasons: Map<string, CandidateReason>;

  /** True only when current results came from the gallery scan (ids are
   * MediaLibrary asset ids). False for folder scans (ids are SAF file
   * URIs) — deletion must pick the right API based on this, not just
   * assume "mobile == gallery", or folder-scanned items would wrongly
   * attempt gallery-asset deletion. */
  usingGallerySource: boolean;

  // ---- derived getters (computed on demand, not stored) ----
  totalReclaimableBytes: () => number;
  currentReviewItem: () => ReviewItem | null;
  reviewRemaining: () => number;
  reviewTotal: () => number;
  assetFor: (id: string) => MediaLibrary.Asset | undefined;

  // ---- actions ----
  startGalleryScan: () => Promise<void>;
  continueWithLimitedAccess: () => Promise<void>;
  openSettings: () => Promise<void>;
  pickMoreLimitedPhotos: () => Promise<void>;
  pickFolderAndScan: () => Promise<void>;
  keepCurrent: () => void;
  deleteCurrent: () => void;
  undoLast: () => void;
  canUndo: () => boolean;
  removeFromTrash: (photo: MediaInfo) => void;
  confirmDeleteTrash: () => Promise<number>;
  deleteBlurry: (selectedIds: Set<string>) => Promise<void>;
  addNewAsset: (asset: MediaLibrary.Asset) => Promise<void>;
  setAiEnabled: (enabled: boolean) => void;
  reset: () => void;
}

let reviewStartedAtMs: number | null = null;

/** Cancellation token for the AI pass currently in flight, if any. A new
 * scan or disabling AI flips this so a stale pass cannot write results for
 * a library that has already changed. */
let activeAiSignal: { cancelled: boolean } | null = null;

/**
 * Builds the swipe queue, optionally excluding items the user has already
 * decided on.
 *
 * The exclusion matters because the queue gets rebuilt whenever the library
 * changes (a new screenshot arrives, a delete completes). Without it, a
 * rebuild re-presents photos the user already swiped — including ones
 * already sitting in the trash, since trashed items stay in `allMedia`
 * until the deletion is actually confirmed. From the user's side that looks
 * like decisions being silently undone.
 */
function buildReviewQueue(groups: DuplicateGroup[], decidedIds?: Set<string>): ReviewItem[] {
  const queue: ReviewItem[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const keeper = group.suggestedKeeper;
    for (const photo of group.photos) {
      if (photo.id === keeper.id) continue;
      if (decidedIds?.has(photo.id)) continue;
      queue.push({ photo, keeper, groupNumber: i + 1, totalGroups: groups.length });
    }
  }
  return queue;
}

function computeBlurryOutsideGroups(media: MediaInfo[], groups: DuplicateGroup[]): MediaInfo[] {
  const groupedIds = new Set(groups.flatMap((g) => g.photos.map((p) => p.id)));
  return media.filter((m) => m.type === 'image' && !groupedIds.has(m.id) && isBlurry(m));
}

export const useScanStore = create<ScanStoreState>()((set, get) => ({
  phase: 'idle',
  progressDone: 0,
  progressTotal: 0,

  allMedia: [],
  groups: [],
  blurryOutsideGroups: [],
  assetsById: new Map(),

  reviewQueue: [],
  reviewCursor: 0,
  trash: [],
  decidedIds: new Set<string>(),

  lastDeletedCount: 0,
  lastFreedBytes: 0,

  metrics: new ScanMetrics(),
  aiEnabled: true,
  aiPhase: 'idle',
  aiProgressDone: 0,
  aiProgressTotal: 0,
  aiReasons: new Map<string, CandidateReason>(),
  usingGallerySource: false,

  totalReclaimableBytes: () => get().groups.reduce((sum, g) => sum + g.reclaimableBytes, 0),
  currentReviewItem: () => {
    const { reviewQueue, reviewCursor } = get();
    return reviewCursor < reviewQueue.length ? reviewQueue[reviewCursor] : null;
  },
  reviewRemaining: () => {
    const { reviewQueue, reviewCursor } = get();
    return reviewQueue.length - reviewCursor;
  },
  reviewTotal: () => get().reviewQueue.length,
  assetFor: (id: string) => get().assetsById.get(id),

  // ---- gallery flow ----

  startGalleryScan: async () => {
    set({ phase: 'requestingPermission' });

    const permission = await gallery.requestGalleryPermission();
    if (permission === 'authorized') {
      await runGalleryScan(set, get);
    } else if (permission === 'limited') {
      set({ phase: 'permissionLimited' });
    } else {
      set({ phase: 'permissionDenied' });
    }
  },

  continueWithLimitedAccess: async () => {
    await runGalleryScan(set, get);
  },

  openSettings: async () => {
    await gallery.openAppSettings();
  },

  pickMoreLimitedPhotos: async () => {
    await gallery.presentLimitedAccessPicker();
    await runGalleryScan(set, get);
  },

  // ---- folder flow ----

  pickFolderAndScan: async () => {
    const directoryUri = await folder.pickFolder();
    if (!directoryUri) return;

    set({ usingGallerySource: false, phase: 'scanning', progressDone: 0, progressTotal: 0 });

    const metrics = get().metrics;
    metrics.reset();
    metrics.pipelineStartedAt = new Date();
    try {
      metrics.freeBytesBeforeScan = (await getStorageSnapshot()).freeBytes;
    } catch (err) {
      console.warn('[scanStore] getStorageSnapshot (before) failed:', err);
    }

    await startBackgroundScan('Scanning folder…').catch((err) =>
      console.warn('[scanStore] startBackgroundScan failed (scan continues in foreground only):', err),
    );

    const result = await folder.scanFolder(directoryUri, (done, total) => {
      set({ progressDone: done, progressTotal: total });
      void updateBackgroundScanProgress(done, total);
    });

    metrics.discoveryDurationMs = result.discoveryDurationMs;
    metrics.indexingDurationMs = result.indexingDurationMs;
    metrics.hashFailureCount = result.hashFailureCount;
    metrics.cacheHitCount = result.cacheHitCount;
    await finishScan(set, get, result.media);
  },

  // ---- shared ----

  keepCurrent: () => {
    const { reviewCursor, reviewQueue } = get();
    if (reviewCursor >= reviewQueue.length) return;
    console.log(`[scanStore] keepCurrent: cursor ${reviewCursor} -> ${reviewCursor + 1} of ${reviewQueue.length}`);
    markReviewProgress(get);
    const item = reviewQueue[reviewCursor];
    set((s) => ({
      reviewCursor: s.reviewCursor + 1,
      decidedIds: new Set(s.decidedIds).add(item.photo.id),
    }));
    markReviewProgress(get);
  },

  deleteCurrent: () => {
    const { reviewQueue, reviewCursor } = get();
    if (reviewCursor >= reviewQueue.length) return;
    console.log(`[scanStore] deleteCurrent: cursor ${reviewCursor} -> ${reviewCursor + 1} of ${reviewQueue.length}`);
    markReviewProgress(get);
    const item = reviewQueue[reviewCursor];
    set((s) => ({
      trash: [...s.trash, item.photo],
      reviewCursor: s.reviewCursor + 1,
      decidedIds: new Set(s.decidedIds).add(item.photo.id),
    }));
    markReviewProgress(get);
  },

  canUndo: () => get().reviewCursor > 0,

  /**
   * Steps back one card and reverses that decision.
   *
   * Swiping is fast and easy to misfire, and until the trash is confirmed
   * every decision is still reversible — so there is no reason the user
   * should have to live with a mis-swipe. Reverses all three pieces of
   * state a decision writes: the cursor, the trash entry (delete only), and
   * the decided-id that keeps rebuilt queues from re-presenting the item.
   *
   * Only reaches back to items still in the current queue; once a deletion
   * is confirmed the files are gone and there is nothing to undo.
   */
  undoLast: () => {
    const { reviewCursor, reviewQueue } = get();
    if (reviewCursor <= 0) return;

    const previous = reviewQueue[reviewCursor - 1];
    if (!previous) return;

    console.log(`[scanStore] undoLast: cursor ${reviewCursor} -> ${reviewCursor - 1}`);
    set((s) => {
      const decided = new Set(s.decidedIds);
      decided.delete(previous.photo.id);
      return {
        reviewCursor: s.reviewCursor - 1,
        // Safe unconditionally: filtering by id is a no-op when the previous
        // action was 'keep' and the photo was never added to the trash.
        trash: s.trash.filter((m) => m.id !== previous.photo.id),
        decidedIds: decided,
      };
    });
  },

  removeFromTrash: (photo: MediaInfo) => {
    set((s) => ({ trash: s.trash.filter((m) => m.id !== photo.id) }));
  },

  deleteBlurry: async (selectedIds: Set<string>): Promise<void> => {
    const { blurryOutsideGroups, usingGallerySource, allMedia, metrics } = get();
    const toDelete = blurryOutsideGroups.filter((m) => selectedIds.has(m.id));
    if (toDelete.length === 0) return;

    const deleteStart = Date.now();
    let deletedIds: Set<string>;

    if (usingGallerySource) {
      const ids = toDelete.map((m) => m.id);
      const deleted = await gallery.deleteAssets(ids);
      deletedIds = new Set(deleted);
    } else {
      deletedIds = new Set<string>();
      for (const m of toDelete) {
        if (m.filePath) {
          const ok = await folder.deleteFile(m.filePath);
          if (ok) deletedIds.add(m.id);
        }
      }
    }

    await removeCached([...deletedIds]);
      // Embeddings are keyed by asset id; leaving them behind would grow the
      // table unboundedly with vectors for files that no longer exist.
      await removeEmbeddings([...deletedIds]);

    const freedBytes = toDelete.filter((m) => deletedIds.has(m.id)).reduce((sum, m) => sum + m.fileSizeBytes, 0);
    metrics.filesDeleted += deletedIds.size;
    metrics.bytesReclaimed += freedBytes;
    metrics.deletionDurationMs += Date.now() - deleteStart;

    const newMedia = allMedia.filter((m) => !deletedIds.has(m.id));
    const newGroups = await groupDuplicates(newMedia);

    set({
      allMedia: newMedia,
      groups: newGroups,
      blurryOutsideGroups: computeBlurryOutsideGroups(newMedia, newGroups),
      reviewQueue: buildReviewQueue(newGroups, get().decidedIds),
      reviewCursor: 0,
    });

    try {
      metrics.freeBytesAfterCleanup = (await getStorageSnapshot()).freeBytes;
    } catch (err) {
      console.warn('[scanStore] getStorageSnapshot (after blurry delete) failed:', err);
    }
  },

  confirmDeleteTrash: async () => {
    const { trash, usingGallerySource, allMedia, metrics } = get();
    const deleteStart = Date.now();
    let deletedCount = 0;
    let freedBytes = 0;
    let remainingTrash = trash;
    let remainingMedia = allMedia;

    if (usingGallerySource) {
      const ids = trash.map((m) => m.id);
      const deletedIds = new Set(await gallery.deleteAssets(ids));
      for (const m of trash) {
        if (deletedIds.has(m.id)) {
          deletedCount++;
          freedBytes += m.fileSizeBytes;
        }
      }
      remainingTrash = trash.filter((m) => !deletedIds.has(m.id));
      remainingMedia = allMedia.filter((m) => !deletedIds.has(m.id));
      await removeCached([...deletedIds]);
      // Embeddings are keyed by asset id; leaving them behind would grow the
      // table unboundedly with vectors for files that no longer exist.
      await removeEmbeddings([...deletedIds]);
    } else {
      const stillFailed: MediaInfo[] = [];
      const deletedIds = new Set<string>();
      for (const m of trash) {
        const ok = m.filePath ? await folder.deleteFile(m.filePath) : false;
        if (ok) {
          deletedCount++;
          freedBytes += m.fileSizeBytes;
          deletedIds.add(m.id);
        } else {
          stillFailed.push(m);
        }
      }
      remainingTrash = stillFailed;
      remainingMedia = allMedia.filter((m) => !deletedIds.has(m.id));
      await removeCached([...deletedIds]);
      // Embeddings are keyed by asset id; leaving them behind would grow the
      // table unboundedly with vectors for files that no longer exist.
      await removeEmbeddings([...deletedIds]);
    }

    metrics.deletionDurationMs = Date.now() - deleteStart;
    metrics.filesDeleted += deletedCount;
    metrics.bytesReclaimed += freedBytes;
    metrics.pipelineFinishedAt = new Date();
    try {
      metrics.freeBytesAfterCleanup = (await getStorageSnapshot()).freeBytes;
    } catch (err) {
      console.warn('[scanStore] getStorageSnapshot (after) failed:', err);
    }

    const groups = await groupDuplicates(remainingMedia);
    set({
      trash: remainingTrash,
      allMedia: remainingMedia,
      groups,
      blurryOutsideGroups: computeBlurryOutsideGroups(remainingMedia, groups),
      reviewQueue: buildReviewQueue(groups, get().decidedIds),
      reviewCursor: 0,
      lastDeletedCount: deletedCount,
      lastFreedBytes: freedBytes,
    });

    return deletedCount;
  },

  addNewAsset: async (asset: MediaLibrary.Asset): Promise<void> => {
    const { phase, allMedia, assetsById, reviewQueue, reviewCursor } = get();
    if (phase !== 'done') return;
    if (assetsById.has(asset.id)) return;

    // Mid-review, do not regroup. Regrouping is a whole-library operation
    // (tens of seconds on a large library) and it would block the JS thread
    // while the user is swiping. A photo that arrived after the scan is also
    // not what the user sat down to review. Record the asset so it isn't
    // reprocessed, and let the next explicit scan fold it into the results.
    const midReview = reviewQueue.length > 0 && reviewCursor < reviewQueue.length;
    if (midReview) {
      const pendingAssets = new Map(assetsById);
      pendingAssets.set(asset.id, asset);
      set({ assetsById: pendingAssets });
      return;
    }

    const info = await gallery.processSingleAsset(asset);
    if (!info) return;

    const newMedia = [...allMedia, info];
    const newAssetsById = new Map(assetsById);
    newAssetsById.set(asset.id, asset);
    const groups = await groupDuplicates(newMedia);

    // Keep the user's existing decisions out of the rebuilt queue, and keep
    // the cursor at the front of what remains rather than resetting to the
    // top of a queue that still contains everything already handled.
    const decidedIds = get().decidedIds;
    set({
      allMedia: newMedia,
      assetsById: newAssetsById,
      groups,
      blurryOutsideGroups: computeBlurryOutsideGroups(newMedia, groups),
      reviewQueue: buildReviewQueue(groups, decidedIds),
      reviewCursor: 0,
    });
  },

  setAiEnabled: (enabled: boolean) => {
    // Cancels any pass in flight so turning AI off takes effect immediately
    // rather than after the current queue drains.
    if (!enabled && activeAiSignal) activeAiSignal.cancelled = true;
    set({ aiEnabled: enabled, aiPhase: 'idle' });
  },

  reset: () => {
    set({
      phase: 'idle',
      allMedia: [],
      groups: [],
      blurryOutsideGroups: [],
      trash: [],
      reviewQueue: [],
      reviewCursor: 0,
      decidedIds: new Set<string>(),
      lastDeletedCount: 0,
      lastFreedBytes: 0,
    });
  },
}));

async function runGalleryScan(
  set: (partial: Partial<ScanStoreState>) => void,
  get: () => ScanStoreState,
): Promise<void> {
  set({ usingGallerySource: true, phase: 'scanning', progressDone: 0, progressTotal: 0 });

  const metrics = get().metrics;
  metrics.reset();
  metrics.pipelineStartedAt = new Date();
  try {
    metrics.freeBytesBeforeScan = (await getStorageSnapshot()).freeBytes;
  } catch (err) {
    console.warn('[scanStore] getStorageSnapshot (before) failed:', err);
  }

  await startBackgroundScan('Scanning your library…').catch((err) =>
    console.warn('[scanStore] startBackgroundScan failed (scan continues in foreground only):', err),
  );

  const result = await gallery.scanDevice((done, total) => {
    set({ progressDone: done, progressTotal: total });
    void updateBackgroundScanProgress(done, total);
  });

  set({ assetsById: result.assetsById });
  metrics.discoveryDurationMs = result.discoveryDurationMs;
  metrics.indexingDurationMs = result.indexingDurationMs;
  metrics.hashFailureCount = result.hashFailureCount;
  metrics.cacheHitCount = result.cacheHitCount;
  metrics.itemsIndexed = result.indexedCount;
  metrics.itemsSkipped = result.skippedCount;
  metrics.itemsFailed = result.failedCount;
  metrics.failureSamples = result.failures.map((f) => ({
    filename: f.filename,
    outcome: f.outcome,
    reason: f.reason,
  }));
  metrics.stageTimings = profiler.snapshot();
  metrics.workerCapacityMs = profiler.workerCapacityMs;
  metrics.concurrency = GALLERY_SCAN_CONCURRENCY;
  await finishScan(set, get, result.media);
}

async function finishScan(
  set: (partial: Partial<ScanStoreState>) => void,
  get: () => ScanStoreState,
  media: MediaInfo[],
): Promise<void> {
  const metrics = get().metrics;

  const groupingStart = Date.now();
  const groups = await groupDuplicates(media);
  metrics.groupingDurationMs = Date.now() - groupingStart;
  // Recorded alongside the indexing stages so the breakdown covers the whole
  // automated pipeline, not just the part inside the worker pool.
  metrics.stageTimings = {
    ...metrics.stageTimings,
    grouping: { totalMs: metrics.groupingDurationMs, count: media.length },
  };

  const blurryOutsideGroups = computeBlurryOutsideGroups(media, groups);

  metrics.itemsDiscovered = media.length;
  metrics.imagesIndexed = media.filter((m) => m.type === 'image').length;
  metrics.videosIndexed = media.filter((m) => m.type === 'video').length;
  metrics.bytesScanned = media.reduce((sum, m) => sum + m.fileSizeBytes, 0);
  metrics.duplicateGroupsFound = groups.length;
  metrics.duplicateItemsFound = groups.reduce((sum, g) => sum + g.photos.length - 1, 0);
  metrics.blurryItemsFound = blurryOutsideGroups.length;

  // Group-size distribution. dHash clustering uses transitive union-find, so
  // a chain of "each similar to the next" can merge many photos that are not
  // all similar to each other. When that happens the review queue spends
  // hundreds of consecutive cards inside one group — which looks to the user
  // like the reference photo never changes. Logging the shape makes that
  // diagnosable instead of guessable.
  if (groups.length > 0) {
    const sizes = groups.map((g) => g.photos.length).sort((a, b) => b - a);
    const biggest = sizes[0];
    const oversized = sizes.filter((s) => s >= 10).length;
    console.log(
      `[scanStore] group sizes — largest=${biggest}, ` +
        `>=10 photos: ${oversized} group(s), median=${sizes[Math.floor(sizes.length / 2)]}, ` +
        `top5=[${sizes.slice(0, 5).join(', ')}]`,
    );
    if (biggest >= 25) {
      console.warn(
        `[scanStore] largest duplicate group has ${biggest} photos — review will show the same ` +
          'reference for that many cards in a row. Likely transitive chaining in clustering.',
      );
    }
  }

  const imagesWithHash = media.filter((m) => m.type === 'image' && m.dHash != null).length;
  const imagesTotal = media.filter((m) => m.type === 'image').length;
  console.log(
    `[scanStore] ${media.length} items scanned, ${imagesWithHash}/${imagesTotal} images successfully hashed, ` +
      `${groups.length} duplicate groups found (${metrics.duplicateItemsFound} duplicate items)`,
  );
  if (imagesTotal > 0 && imagesWithHash === 0) {
    console.error(
      '[scanStore] every image failed to hash — duplicate detection will find nothing. ' +
        'Check the [hashing] warnings above for the actual decode failure reason.',
    );
  }

  reviewStartedAtMs = null;

  set({
    allMedia: media,
    groups,
    blurryOutsideGroups,
    reviewQueue: buildReviewQueue(groups),
    reviewCursor: 0,
    // A fresh scan is a fresh review: the user explicitly asked to start
    // over, so prior keep/delete decisions should not filter this queue.
    decidedIds: new Set<string>(),
    phase: 'done',
  });

  // Results are on screen now. The AI pass runs afterwards and refines them
  // in place — it is never allowed to delay the user seeing a finished scan.
  void startAiEnhancement(set, get);

  void stopBackgroundScan();
  const reclaimable = groups.reduce((sum, g) => sum + g.reclaimableBytes, 0);
  void notifyScanComplete(
    groups.length > 0
      ? `${groups.length} duplicate group${groups.length === 1 ? '' : 's'} found, ${formatBytes(reclaimable)} reclaimable.`
      : `Scanned ${media.length} items — no duplicates found.`,
  );
}

function markReviewProgress(get: () => ScanStoreState): void {
  const { reviewQueue, reviewCursor, metrics } = get();
  if (reviewStartedAtMs === null) {
    reviewStartedAtMs = Date.now();
  }
  if (reviewCursor >= reviewQueue.length && reviewStartedAtMs !== null) {
    metrics.reviewDurationMs = Date.now() - reviewStartedAtMs;
  }
}

/**
 * Runs the on-device AI pass after a scan has finished.
 *
 * Fire-and-forget on purpose: `finishScan` has already set phase 'done' and
 * published results, so this only ever improves what is already on screen.
 * Every failure path leaves the existing groups untouched.
 *
 * Cancellation is cooperative via a token that a new scan flips, so starting
 * another scan abandons the previous enhancement instead of letting two
 * passes write to the store.
 */
async function startAiEnhancement(
  set: (partial: Partial<ScanStoreState>) => void,
  get: () => ScanStoreState,
): Promise<void> {
  if (!get().aiEnabled) return;

  // Invalidate any pass still running from a previous scan.
  if (activeAiSignal) activeAiSignal.cancelled = true;
  const signal = { cancelled: false };
  activeAiSignal = signal;

  const metrics = get().metrics;
  metrics.aiStatus = 'running';
  set({ aiPhase: 'running', aiProgressDone: 0, aiProgressTotal: 0 });

  try {
    const { width, height } = Dimensions.get('window');
    const screenAspect = width > 0 && height > 0 ? width / height : 0.462;

    const result = await runAiEnhancement({
      media: get().allMedia,
      groups: get().groups,
      screenAspect,
      signal,
      onProgress: ({ done, total }) => {
        if (signal.cancelled) return;
        set({ aiProgressDone: done, aiProgressTotal: total });
      },
    });

    if (signal.cancelled) return;

    const o = result.outcome;
    metrics.aiStatus = o.status === 'completed' ? 'completed' : o.status;
    metrics.aiUnavailableReason = o.reason ?? null;
    metrics.aiModelVariant = getLoadedVariant();
    metrics.aiCandidatesConsidered = o.candidatesConsidered;
    metrics.aiCandidatesProcessed = o.candidatesProcessed;
    metrics.aiCacheHits = o.cacheHits;
    metrics.aiInferenceCount = o.inferenceCount;
    metrics.aiFailures = o.failures;
    metrics.aiMergesApplied = o.mergesApplied;
    metrics.aiDurationMs = o.durationMs;
    metrics.aiCappedAt = o.cappedAt;
    metrics.stageTimings = profiler.snapshot();

    console.log(
      `[ai] ${o.status}: ${o.candidatesProcessed}/${o.candidatesConsidered} candidates, ` +
        `${o.cacheHits} cached, ${o.inferenceCount} inferred, ${o.failures} failed, ` +
        `${o.mergesApplied} merges in ${o.durationMs}ms`,
    );

    if (o.status !== 'completed' || o.mergesApplied === 0) {
      set({ aiPhase: o.status === 'completed' ? 'done' : 'unavailable', aiReasons: result.reasons });
      return;
    }

    // Regrouping changes the review queue, so preserve decisions the user has
    // already made — the AI must never re-present something already judged.
    const decided = get().decidedIds;
    const newGroups = result.groups;
    const blurry = computeBlurryOutsideGroups(get().allMedia, newGroups);

    metrics.duplicateGroupsFound = newGroups.length;
    metrics.duplicateItemsFound = newGroups.reduce((sum, g) => sum + g.photos.length - 1, 0);
    metrics.blurryItemsFound = blurry.length;

    set({
      groups: newGroups,
      blurryOutsideGroups: blurry,
      reviewQueue: buildReviewQueue(newGroups, decided),
      aiPhase: 'done',
      aiReasons: result.reasons,
    });
  } catch (err) {
    // AI is an enhancement layer. A crash here must leave the scan intact.
    console.warn('[ai] enhancement pass failed, scan results unchanged:', err);
    get().metrics.aiStatus = 'unavailable';
    get().metrics.aiUnavailableReason = err instanceof Error ? err.message : String(err);
    set({ aiPhase: 'unavailable' });
  } finally {
    if (activeAiSignal === signal) activeAiSignal = null;
  }
}
