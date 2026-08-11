import * as FileSystem from 'expo-file-system/legacy';

export interface StorageSnapshot {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedFraction: number;
}

/** Device-wide storage (not app-specific) — the same numbers Android's own
 * Settings > Storage screen shows. */
export async function getStorageSnapshot(): Promise<StorageSnapshot> {
  const [freeBytes, totalBytes] = await Promise.all([
    FileSystem.getFreeDiskStorageAsync(),
    FileSystem.getTotalDiskCapacityAsync(),
  ]);
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const usedFraction = totalBytes === 0 ? 0 : usedBytes / totalBytes;
  return { totalBytes, freeBytes, usedBytes, usedFraction };
}
