import * as FileSystem from 'expo-file-system/legacy';
import type { JunkFile } from '../models/JunkFile';
import { isJunkCandidate } from '../models/JunkFile';
import { categoryOf, nameAndExt, looksUnused, markDuplicates } from './junkClassify';
import { SHARED_STORAGE_ROOT } from './permissions';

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

/**
 * Directories skipped when walking shared storage with All Files Access.
 *
 * `Android/` holds other apps' private data. It is deliberately excluded on
 * privacy grounds, not just technical ones — we do not want other apps'
 * files even where the OS would hand them over. (On Android 11+ `data/`
 * and `obb/` are unreadable anyway, but the exclusion is the intent.)
 *
 * Nothing else is skipped: APKs, archives, audio and documents turn up in
 * DCIM, Downloads, WhatsApp folders and everywhere else, so excluding
 * "media folders" would silently miss exactly the files this scan exists to
 * find. Photos and videos found here are still handed back as media (see
 * categoryOf) and left to the gallery scanner.
 */
const SKIP_DIRS = new Set(['Android', '.thumbnails', '.trash', '.trashed']);

/** Guards against pathological trees (deep nesting, symlink loops) turning
 * a scan into a hang. Real user storage is nowhere near this deep. */
const MAX_DEPTH = 12;

/**
 * Recursively lists plain filesystem paths under shared storage.
 *
 * Separate from `listAllFiles` because this walks real `file://` paths
 * (available only with All Files Access) rather than SAF document URIs.
 * Unreadable directories are skipped rather than aborting the walk — with
 * device-wide scanning it is normal to meet folders Android will not open,
 * and one of them must not cost the user the entire scan.
 */
async function listAllFilesDirect(dirUri: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) return [];

  let names: string[];
  try {
    names = await FileSystem.readDirectoryAsync(dirUri);
  } catch {
    return [];
  }

  const files: string[] = [];
  for (const name of names) {
    // Checked at every depth, not just the root: a nested `Android/` or
    // cache dir must be excluded wherever it appears, and relying on depth
    // would let one through on an OEM layout that nests differently.
    if (SKIP_DIRS.has(name)) continue;
    if (name.startsWith('.')) continue;

    const child = dirUri.endsWith('/') ? `${dirUri}${name}` : `${dirUri}/${name}`;
    try {
      const info = await FileSystem.getInfoAsync(child);
      if (!info.exists) continue;
      if (info.isDirectory) {
        files.push(...(await listAllFilesDirect(child, depth + 1)));
      } else {
        files.push(child);
      }
    } catch {
      // Unreadable entry — skip it and keep walking.
    }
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
  /** When true, walk plain file:// paths instead of SAF document URIs.
   * Only valid with All Files Access — see scanAllSharedStorage. */
  direct = false,
): Promise<JunkScanResult> {
  const discoveryStart = Date.now();
  const allUris = direct
    ? await listAllFilesDirect(directoryUri)
    : await listAllFiles(directoryUri);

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

/**
 * Scans all reachable shared storage, rather than a single picked folder.
 *
 * Requires All Files Access; the caller must check that first. This is what
 * makes device-wide APK/archive/document detection possible — with SAF
 * alone the user has to pick each folder by hand, so anything they didn't
 * think to pick (the usual case for stray APKs) was simply never found.
 *
 * Still bounded by Android: other apps' private directories under
 * Android/data and Android/obb remain unreadable on Android 11+ even with
 * this permission, and system partitions are never exposed. "Everything
 * Android allows", not "everything".
 */
export async function scanAllSharedStorage(
  onProgress: (done: number, total: number) => void,
  concurrency = 8,
): Promise<JunkScanResult> {
  return scanFolderForJunk(SHARED_STORAGE_ROOT, onProgress, concurrency, true);
}

/**
 * Deletes a junk file, choosing the API that matches how it was found.
 *
 * SAF document URIs must go through StorageAccessFramework; plain file://
 * paths discovered via All Files Access must not (SAF cannot resolve them).
 * Getting this wrong silently fails to delete, which for a cleanup app
 * means telling the user space was freed when it was not.
 */
export async function deleteJunkFile(uri: string): Promise<boolean> {
  try {
    if (uri.startsWith('content://')) {
      await FileSystem.StorageAccessFramework.deleteAsync(uri);
    } else {
      await FileSystem.deleteAsync(uri, { idempotent: false });
    }
    return true;
  } catch (err) {
    console.warn(`[junkScanner] delete failed for ${uri}:`, err);
    return false;
  }
}
