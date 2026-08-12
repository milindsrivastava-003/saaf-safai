import { create } from 'zustand';
import type { JunkFile } from '../models/JunkFile';
import { isJunkCandidate } from '../models/JunkFile';
import { pickFolder } from '../services/folderScanner';
import { scanFolderForJunk, scanAllSharedStorage, deleteJunkFile } from '../services/junkScanner';
import { checkAllFilesAccess } from '../services/permissions';
import {
  startBackgroundScan,
  updateBackgroundScanProgress,
  stopBackgroundScan,
  notifyScanComplete,
} from '../services/backgroundScan';
import { formatBytes } from '../utils/format';
import { getStorageSnapshot } from '../services/deviceStorage';
import { useScanStore } from './scanStore';

export type JunkPhase = 'idle' | 'scanning' | 'done';

interface JunkStoreState {
  phase: JunkPhase;
  progressDone: number;
  progressTotal: number;

  files: JunkFile[];
  selectedIds: Set<string>;

  lastDeletedCount: number;
  lastFreedBytes: number;

  /** True when a device-wide scan was requested but All Files Access isn't
   * granted, so the UI can explain and offer the settings route. */
  needsAllFilesAccess: boolean;
  /** Whether the last scan covered all shared storage or one picked folder —
   * shown so "we found nothing" is never ambiguous about how much we looked at. */
  lastScanWasFullDevice: boolean;

  candidateBytes: () => number;
  selectedBytes: () => number;

  startScan: () => Promise<void>;
  startFullScan: () => Promise<void>;
  toggleSelect: (id: string) => void;
  selectAllCandidates: () => void;
  clearSelection: () => void;
  deleteSelected: () => Promise<number>;
  reset: () => void;
}

export const useJunkStore = create<JunkStoreState>()((set, get) => ({
  phase: 'idle',
  progressDone: 0,
  progressTotal: 0,
  files: [],
  selectedIds: new Set(),
  lastDeletedCount: 0,
  lastFreedBytes: 0,
  needsAllFilesAccess: false,
  lastScanWasFullDevice: false,

  candidateBytes: () => get().files.filter(isJunkCandidate).reduce((sum, f) => sum + f.sizeBytes, 0),
  selectedBytes: () => {
    const { files, selectedIds } = get();
    return files.filter((f) => selectedIds.has(f.id)).reduce((sum, f) => sum + f.sizeBytes, 0);
  },

  startScan: async () => {
    const directoryUri = await pickFolder();
    if (!directoryUri) return;
    await runJunkScan(set, false, directoryUri);
  },

  /**
   * Device-wide scan of shared storage. This is the mode that finds stray
   * APKs and archives: the folder-pick flow only ever sees the one folder
   * the user thought to choose, so anything sitting somewhere they didn't
   * pick was never discovered at all.
   */
  startFullScan: async () => {
    const access = await checkAllFilesAccess();
    if (access !== 'granted') {
      set({ needsAllFilesAccess: true });
      return;
    }
    set({ needsAllFilesAccess: false });
    await runJunkScan(set, true);
  },

  toggleSelect: (id: string) => {
    set((s) => {
      const next = new Set(s.selectedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { selectedIds: next };
    });
  },

  selectAllCandidates: () => {
    set((s) => ({ selectedIds: new Set(s.files.filter(isJunkCandidate).map((f) => f.id)) }));
  },

  clearSelection: () => set({ selectedIds: new Set() }),

  deleteSelected: async () => {
    const { files, selectedIds } = get();
    const toDelete = files.filter((f) => selectedIds.has(f.id));

    let deletedCount = 0;
    let freedBytes = 0;
    const deletedIds = new Set<string>();

    for (const f of toDelete) {
      const ok = await deleteJunkFile(f.uri);
      if (ok) {
        deletedCount++;
        freedBytes += f.sizeBytes;
        deletedIds.add(f.id);
      }
    }

    set((s) => ({
      files: s.files.filter((f) => !deletedIds.has(f.id)),
      selectedIds: new Set([...s.selectedIds].filter((id) => !deletedIds.has(id))),
      lastDeletedCount: deletedCount,
      lastFreedBytes: freedBytes,
    }));

    try {
      useScanStore.getState().metrics.freeBytesAfterCleanup = (await getStorageSnapshot()).freeBytes;
    } catch (err) {
      console.warn('[junkStore] getStorageSnapshot (after) failed:', err);
    }

    return deletedCount;
  },

  reset: () => {
    set({
      phase: 'idle',
      files: [],
      selectedIds: new Set(),
      progressDone: 0,
      progressTotal: 0,
      lastDeletedCount: 0,
      lastFreedBytes: 0,
    });
  },
}));

/**
 * Shared body of both junk scan modes.
 *
 * Pulled out so the folder-picked and device-wide scans cannot drift in how
 * they report progress, preselect candidates or notify — the only thing
 * that differs between them is which tree gets walked.
 */
async function runJunkScan(
  set: (partial: Partial<JunkStoreState>) => void,
  fullDevice: boolean,
  directoryUri?: string,
): Promise<void> {
  set({
    phase: 'scanning',
    progressDone: 0,
    progressTotal: 0,
    files: [],
    selectedIds: new Set(),
    lastScanWasFullDevice: fullDevice,
  });

  try {
    useScanStore.getState().metrics.freeBytesBeforeScan = (await getStorageSnapshot()).freeBytes;
  } catch (err) {
    console.warn('[junkStore] getStorageSnapshot (before) failed:', err);
  }

  await startBackgroundScan('Scanning for junk files…').catch((err) =>
    console.warn('[junkStore] startBackgroundScan failed (scan continues in foreground only):', err),
  );

  const onProgress = (done: number, total: number) => {
    set({ progressDone: done, progressTotal: total });
    void updateBackgroundScanProgress(done, total);
  };

  let result;
  try {
    result = fullDevice
      ? await scanAllSharedStorage(onProgress)
      : await scanFolderForJunk(directoryUri as string, onProgress);
  } catch (err) {
    // A failed scan must not strand the UI in 'scanning' forever.
    console.error('[junkStore] junk scan failed:', err);
    set({ phase: 'idle' });
    void stopBackgroundScan();
    return;
  }

  const preselected = new Set(result.files.filter(isJunkCandidate).map((f) => f.id));
  set({ phase: 'done', files: result.files, selectedIds: preselected });

  void stopBackgroundScan();
  void notifyScanComplete(
    result.candidateCount > 0
      ? `${result.candidateCount} junk file(s) found, ${formatBytes(result.candidateBytes)} reclaimable.`
      : fullDevice
        ? 'No junk found in accessible storage.'
        : 'No junk found in that folder.',
  );
}
