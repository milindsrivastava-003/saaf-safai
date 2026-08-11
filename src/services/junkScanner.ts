import * as FileSystem from 'expo-file-system/legacy';
import type { JunkFile } from '../models/JunkFile';
import { isJunkCandidate } from '../models/JunkFile';
import { categoryOf, nameAndExt, looksUnused, markDuplicates } from './junkClassify';

/**
 * Junk beyond photos/videos, scoped to what Android's Storage Access
 * Framework actually allows: any folder the user explicitly picks (e.g.
 * Downloads, WhatsApp Media). This does NOT and cannot reach other apps'
 * private caches or system folders — that needs MANAGE_EXTERNAL_STORAGE,
 * a heavily Play-Store-restricted permission this app doesn't request.
 */

async function listAllFiles(directoryUri: string): Promise<string[]> {
  const entries = await FileSystem.StorageAccessFramework.readDirectoryAsync(directoryUri);
  const files: string[] = [];
  for (const uri of entries) {
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) continue;
    if (info.isDirectory) {
      files.push(...(await listAllFiles(uri)));
      continue;
    }
    files.push(uri);
  }
  return files;
}

export interface JunkScanResult {
  files: JunkFile[];
  candidateCount: number;
  candidateBytes: number;
  discoveryDurationMs: number;
}

/** Scans a picked folder recursively for non-media junk: APKs, archives,
 * documents, cache/temp files. Flags exact-duplicates and old+large
 * "probably unused" files (see junkClassify.ts for the pure logic). File
 * info lookups run through a small worker pool since they're cheap I/O,
 * not CPU work. */
export async function scanFolderForJunk(
  directoryUri: string,
  onProgress: (done: number, total: number) => void,
  concurrency = 8,
): Promise<JunkScanResult> {
  const discoveryStart = Date.now();
  const allUris = await listAllFiles(directoryUri);

  const total = allUris.length;
  const infos: (FileSystem.FileInfo | null)[] = new Array(total);
  let done = 0;
  onProgress(0, total);

  let nextIndex = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex++;
      if (i >= total) return;
      try {
        infos[i] = await FileSystem.getInfoAsync(allUris[i]);
      } catch (err) {
        infos[i] = null;
        console.warn(`[junkScanner] getInfoAsync failed for ${allUris[i]}:`, err);
      }
      done++;
      onProgress(done, total);
    }
  }
  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  let files: JunkFile[] = [];
  for (let i = 0; i < total; i++) {
    const info = infos[i];
    if (!info || !info.exists || info.isDirectory) continue;

    const { name, ext } = nameAndExt(allUris[i]);
    const category = categoryOf(ext);
    if (category === null) continue; // media file — not this scanner's job

    const sizeBytes = info.size ?? 0;
    const modified = new Date(info.modificationTime ? info.modificationTime * 1000 : Date.now());

    files.push({
      id: allUris[i],
      uri: allUris[i],
      name,
      category,
      extension: ext,
      sizeBytes,
      modified,
      duplicateGroupId: null,
      looksUnused: looksUnused(sizeBytes, modified),
    });
  }

  files = markDuplicates(files);

  const discoveryDurationMs = Date.now() - discoveryStart;
  const candidates = files.filter(isJunkCandidate);
  const candidateBytes = candidates.reduce((sum, f) => sum + f.sizeBytes, 0);

  console.log(
    `[junkScanner] scanned ${files.length} non-media files in ${discoveryDurationMs}ms, ` +
      `${candidates.length} junk candidates (${candidateBytes} bytes)`,
  );

  return { files, candidateCount: candidates.length, candidateBytes, discoveryDurationMs };
}

/** SAF content:// URIs need StorageAccessFramework's delete, not a plain
 * filesystem delete. */
export async function deleteJunkFile(uri: string): Promise<boolean> {
  try {
    await FileSystem.StorageAccessFramework.deleteAsync(uri);
    return true;
  } catch (err) {
    console.warn(`[junkScanner] delete failed for ${uri}:`, err);
    return false;
  }
}
