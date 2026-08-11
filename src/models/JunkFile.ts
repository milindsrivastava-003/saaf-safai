export type JunkCategory = 'apk' | 'archive' | 'document' | 'cache' | 'other';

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

export function isJunkCandidate(f: JunkFile): boolean {
  return f.category === 'apk' || f.duplicateGroupId != null || f.looksUnused;
}

export const CATEGORY_LABEL: Record<JunkCategory, string> = {
  apk: 'APK',
  archive: 'Archive',
  document: 'Document',
  cache: 'Cache/temp',
  other: 'Other',
};
