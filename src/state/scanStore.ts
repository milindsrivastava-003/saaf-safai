import { create } from 'zustand';
import type * as MediaLibrary from 'expo-media-library/legacy';
import type { MediaInfo } from '../models/MediaInfo';
import { isBlurry } from '../models/MediaInfo';
import { ScanMetrics } from '../models/ScanMetrics';
import { DuplicateGroup, groupDuplicates } from '../services/grouping';
import * as gallery from '../services/galleryScanner';
import * as folder from '../services/folderScanner';
import { removeCached } from '../services/hashCache';
import {
  startBackgroundScan,
  updateBackgroundScanProgress,
  stopBackgroundScan,
  notifyScanComplete,
} from '../services/backgroundScan';
import { formatBytes } from '../utils/format';
import { getStorageSnapshot } from '../services/deviceStorage';

export interface ReviewItem {
  photo: MediaInfo;
  keeper: MediaInfo;
  groupNumber: number;
  totalGroups: number;
}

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

  lastDeletedCount: number;
  lastFreedBytes: number;

  metrics: ScanMetrics;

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
  removeFromTrash: (photo: MediaInfo) => void;
  confirmDeleteTrash: () => Promise<number>;
  deleteBlurry: (selectedIds: Set<string>) => Promise<void>;
  addNewAsset: (asset: MediaLibrary.Asset) => Promise<void>;
  reset: () => void;
}

let reviewStartedAtMs: number | null = null;

function buildReviewQueue(groups: DuplicateGroup[]): ReviewItem[] {
  const queue: ReviewItem[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const keeper = group.suggestedKeeper;
    for (const photo of group.photos) {
      if (photo.id === keeper.id) continue;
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

  lastDeletedCount: 0,
  lastFreedBytes: 0,

  metrics: new ScanMetrics(),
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
    set((s) => ({ reviewCursor: s.reviewCursor + 1 }));
    markReviewProgress(get);
  },

  deleteCurrent: () => {
    const { reviewQueue, reviewCursor } = get();
    if (reviewCursor >= reviewQueue.length) return;
    console.log(`[scanStore] deleteCurrent: cursor ${reviewCursor} -> ${reviewCursor + 1} of ${reviewQueue.length}`);
    markReviewProgress(get);
    const item = reviewQueue[reviewCursor];
    set((s) => ({ trash: [...s.trash, item.photo], reviewCursor: s.reviewCursor + 1 }));
    markReviewProgress(get);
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
      reviewQueue: buildReviewQueue(newGroups),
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
      reviewQueue: buildReviewQueue(groups),
      reviewCursor: 0,
      lastDeletedCount: deletedCount,
      lastFreedBytes: freedBytes,
    });

    return deletedCount;
  },

  addNewAsset: async (asset: MediaLibrary.Asset): Promise<void> => {
    const { phase, allMedia, assetsById } = get();
    if (phase !== 'done') return;
    if (assetsById.has(asset.id)) return;

    const info = await gallery.processSingleAsset(asset);
    if (!info) return;

    const newMedia = [...allMedia, info];
    const newAssetsById = new Map(assetsById);
    newAssetsById.set(asset.id, asset);
    const groups = await groupDuplicates(newMedia);

    set({
      allMedia: newMedia,
      assetsById: newAssetsById,
      groups,
      blurryOutsideGroups: computeBlurryOutsideGroups(newMedia, groups),
      reviewQueue: buildReviewQueue(groups),
      reviewCursor: 0,
    });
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

  const blurryOutsideGroups = computeBlurryOutsideGroups(media, groups);

  metrics.itemsDiscovered = media.length;
  metrics.imagesIndexed = media.filter((m) => m.type === 'image').length;
  metrics.videosIndexed = media.filter((m) => m.type === 'video').length;
  metrics.bytesScanned = media.reduce((sum, m) => sum + m.fileSizeBytes, 0);
  metrics.duplicateGroupsFound = groups.length;
  metrics.duplicateItemsFound = groups.reduce((sum, g) => sum + g.photos.length - 1, 0);
  metrics.blurryItemsFound = blurryOutsideGroups.length;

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
    phase: 'done',
  });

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
