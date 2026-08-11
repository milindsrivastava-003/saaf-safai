import { create } from 'zustand';
import type { JunkFile } from '../models/JunkFile';
import { isJunkCandidate } from '../models/JunkFile';
import { pickFolder } from '../services/folderScanner';
import { scanFolderForJunk, deleteJunkFile } from '../services/junkScanner';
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

  candidateBytes: () => number;
  selectedBytes: () => number;

  startScan: () => Promise<void>;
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

  candidateBytes: () => get().files.filter(isJunkCandidate).reduce((sum, f) => sum + f.sizeBytes, 0),
  selectedBytes: () => {
    const { files, selectedIds } = get();
    return files.filter((f) => selectedIds.has(f.id)).reduce((sum, f) => sum + f.sizeBytes, 0);
  },

  startScan: async () => {
    const directoryUri = await pickFolder();
    if (!directoryUri) return;

    set({ phase: 'scanning', progressDone: 0, progressTotal: 0, files: [], selectedIds: new Set() });

    try {
      useScanStore.getState().metrics.freeBytesBeforeScan = (await getStorageSnapshot()).freeBytes;
    } catch (err) {
      console.warn('[junkStore] getStorageSnapshot (before) failed:', err);
    }

    await startBackgroundScan('Scanning for junk files…').catch((err) =>
      console.warn('[junkStore] startBackgroundScan failed (scan continues in foreground only):', err),
    );

    const result = await scanFolderForJunk(directoryUri, (done, total) => {
      set({ progressDone: done, progressTotal: total });
      void updateBackgroundScanProgress(done, total);
    });

    const preselected = new Set(result.files.filter(isJunkCandidate).map((f) => f.id));
    set({ phase: 'done', files: result.files, selectedIds: preselected });

    void stopBackgroundScan();
    void notifyScanComplete(
      result.candidateCount > 0
        ? `${result.candidateCount} junk file(s) found, ${formatBytes(result.candidateBytes)} reclaimable.`
        : 'No junk found in that folder.',
    );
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
