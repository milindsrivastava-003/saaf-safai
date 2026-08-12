export type JunkCategory = 'apk' | 'archive' | 'document' | 'audio' | 'cache' | 'other';

export interface JunkFile {
  id: string; // SAF file uri
  uri: string;
  name: string;
  category: JunkCategory;
  extension: string;
  sizeBytes: number;
  modified: Date;
  /** Files sharing extension + exact byte size are grouped under the same
   * id — a strong signal of an exact duplicate (same APK/PDF/zip saved
   * twice), unlike photos this needs no content hashing to detect. */
  duplicateGroupId: string | null;
  /** Old + large — the standard heuristic real cleaner apps use, since
   * Android doesn't reliably expose last-*access* time, only modified. */
  looksUnused: boolean;
}

/**
 * Whether a file is pre-ticked for deletion.
 *
 * Audio is deliberately excluded from the "old and large" rule: music the
 * user hasn't opened in months is not junk, it's a library, and a scan that
 * silently pre-selects someone's music for deletion is the kind of mistake
 * that loses all trust in the app. Audio still shows up in the list and can
 * be selected manually — it is just never selected *for* them.
 */
export function isJunkCandidate(f: JunkFile): boolean {
  if (f.category === 'apk') return true;
  if (f.duplicateGroupId != null) return true;
  if (f.category === 'audio') return false;
  return f.looksUnused;
}

export const CATEGORY_LABEL: Record<JunkCategory, string> = {
  apk: 'APK',
  archive: 'Archive',
  document: 'Document',
  audio: 'Audio',
  cache: 'Cache/temp',
  other: 'Other',
};
