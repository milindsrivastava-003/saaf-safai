/**
 * Pure classification logic — no filesystem dependency, so unlike
 * junkScanner.ts (which needs SAF/native I/O) this is fully unit-testable.
 */
import type { JunkFile, JunkCategory } from '../models/JunkFile';

const APK_EXT = new Set(['.apk', '.xapk', '.apks', '.apkm', '.obb']);
const ARCHIVE_EXT = new Set([
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.bz2',
  '.xz',
  '.zst',
  '.iso',
  '.cab',
  '.tgz',
]);
const DOCUMENT_EXT = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.csv',
  '.rtf',
  '.odt',
  '.ods',
  '.epub',
  '.mobi',
]);
/** Audio is classified here rather than in the media scanner: that scanner
 * queries MediaStore for photos/videos only, so audio files would otherwise
 * be invisible everywhere. Reached as plain files via All Files Access,
 * which is why no READ_MEDIA_AUDIO permission is needed. */
const AUDIO_EXT = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.flac',
  '.ogg',
  '.opus',
  '.wma',
  '.amr',
  '.mid',
  '.midi',
]);
const CACHE_EXT = new Set([
  '.tmp',
  '.log',
  '.cache',
  '.bak',
  '.old',
  '.dmp',
  '.part',
  '.crdownload',
  '.download',
  '.partial',
]);
// Media files are the photo/video scanner's job, not this one's.
const MEDIA_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.bmp',
  '.webp',
  '.heic',
  '.gif',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
]);

export const UNUSED_AGE_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
export const UNUSED_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

/** Returns null for media files — those are the photo/video scanner's job. */
export function categoryOf(ext: string): JunkCategory | null {
  if (APK_EXT.has(ext)) return 'apk';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  if (DOCUMENT_EXT.has(ext)) return 'document';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (CACHE_EXT.has(ext)) return 'cache';
  if (MEDIA_EXT.has(ext)) return null;
  return 'other';
}

export function nameAndExt(uri: string): { name: string; ext: string } {
  const name = decodeURIComponent(uri.split('/').pop() ?? '');
  const dot = name.lastIndexOf('.');
  return { name, ext: dot === -1 ? '' : name.substring(dot).toLowerCase() };
}

export function looksUnused(sizeBytes: number, modified: Date, now: number = Date.now()): boolean {
  return sizeBytes > UNUSED_SIZE_BYTES && now - modified.getTime() > UNUSED_AGE_MS;
}

/** Exact-duplicate detection: same extension + same byte size. No content
 * hashing needed — for documents/archives/APKs an exact size match on top
 * of the same extension is already a very strong duplicate signal. Mutates
 * each file's `duplicateGroupId` in place and also returns the array. */
export function markDuplicates(files: JunkFile[]): JunkFile[] {
  const bySignature = new Map<string, JunkFile[]>();
  for (const f of files) {
    if (f.sizeBytes === 0) continue;
    const sig = `${f.extension}:${f.sizeBytes}`;
    if (!bySignature.has(sig)) bySignature.set(sig, []);
    bySignature.get(sig)!.push(f);
  }
  for (const [sig, group] of bySignature) {
    if (group.length > 1) for (const f of group) f.duplicateGroupId = sig;
  }
  return files;
}
