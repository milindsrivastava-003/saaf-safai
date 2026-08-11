import type { MediaInfo } from '../models/MediaInfo';
import { hammingDistance } from './hashMath';

/** <= this many differing bits counts as "near-duplicate" (covers
 * re-compression, minor crop, burst shots). */
export const DUPLICATE_HAMMING_THRESHOLD = 8;

/** Videos are now hashed too (a keyframe run through the same dHash
 * pipeline as photos), but a single frame is a weaker signal than a whole
 * photo — a looser threshold than images', paired with a duration check,
 * avoids false positives from unrelated clips that happen to open on a
 * similar-looking frame. */
export const VIDEO_KEYFRAME_HAMMING_THRESHOLD = 10;
export const VIDEO_DURATION_TOLERANCE_SECONDS = 2;

/** Fallback for when a keyframe hash isn't available on one/both sides
 * (extraction failure, or an older cached entry): same duration + same
 * resolution + file size within this fraction of each other (catches
 * re-saves, WhatsApp forwards, exact re-downloads). */
export const VIDEO_SIZE_TOLERANCE = 0.05;

export class DuplicateGroup {
  photos: MediaInfo[];
  constructor(photos: MediaInfo[]) {
    this.photos = photos;
  }

  get suggestedKeeper(): MediaInfo {
    const sorted = [...this.photos].sort((a, b) => {
      const resA = a.width * a.height;
      const resB = b.width * b.height;
      if (resA !== resB) return resB - resA;
      const blurA = a.blurScore ?? 0;
      const blurB = b.blurScore ?? 0;
      return blurB - blurA;
    });
    return sorted[0];
  }

  get reclaimableBytes(): number {
    const keeper = this.suggestedKeeper;
    return this.photos
      .filter((p) => p.id !== keeper.id)
      .reduce((sum, p) => sum + p.fileSizeBytes, 0);
  }
}

/** Union-find clustering, generic over any "these two are duplicates" test. */
function cluster(items: MediaInfo[], isDuplicate: (a: MediaInfo, b: MediaInfo) => boolean): DuplicateGroup[] {
  const parent = items.map((_, i) => i);

  function find(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }

  function union(a: number, b: number): void {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }

  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (isDuplicate(items[i], items[j])) union(i, j);
    }
  }

  const clusters = new Map<number, MediaInfo[]>();
  for (let i = 0; i < items.length; i++) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root)!.push(items[i]);
  }

  return [...clusters.values()].filter((g) => g.length > 1).map((g) => new DuplicateGroup(g));
}

function imagesMatch(a: MediaInfo, b: MediaInfo): boolean {
  if (a.dHash == null || b.dHash == null) return false;
  return hammingDistance(a.dHash, b.dHash) <= DUPLICATE_HAMMING_THRESHOLD;
}

function videosMatch(a: MediaInfo, b: MediaInfo): boolean {
  // Primary signal: keyframe similarity, when both videos have one.
  if (a.dHash != null && b.dHash != null) {
    if (hammingDistance(a.dHash, b.dHash) > VIDEO_KEYFRAME_HAMMING_THRESHOLD) return false;

    const durationKnown = a.durationSeconds > 0 && b.durationSeconds > 0;
    if (durationKnown) {
      return Math.abs(a.durationSeconds - b.durationSeconds) <= VIDEO_DURATION_TOLERANCE_SECONDS;
    }
    // Duration unknown (folder scan) — keyframe match plus a loose size
    // sanity check so two unrelated clips with a similar first frame
    // don't get merged just because neither has duration metadata.
    if (a.fileSizeBytes > 0 && b.fileSizeBytes > 0) {
      const diff = Math.abs(a.fileSizeBytes - b.fileSizeBytes);
      const avg = (a.fileSizeBytes + b.fileSizeBytes) / 2;
      return diff / avg <= VIDEO_SIZE_TOLERANCE * 4;
    }
    return true;
  }

  // Fallback: no keyframe hash on one/both sides — metadata only.
  // Folder-scanned videos can't cheaply read duration/resolution (0,0,0 =
  // unknown); without that signal, fall back to requiring an exact
  // byte-size match rather than the tolerance check below, which would
  // otherwise treat every unknown-metadata video as a match for every other.
  const unknownMetaA = a.durationSeconds === 0 && a.width === 0 && a.height === 0;
  const unknownMetaB = b.durationSeconds === 0 && b.width === 0 && b.height === 0;
  if (unknownMetaA || unknownMetaB) {
    return a.fileSizeBytes > 0 && a.fileSizeBytes === b.fileSizeBytes;
  }

  if (a.durationSeconds !== b.durationSeconds) return false;
  if (a.width !== b.width || a.height !== b.height) return false;
  if (a.fileSizeBytes === 0 || b.fileSizeBytes === 0) return false;
  const diff = Math.abs(a.fileSizeBytes - b.fileSizeBytes);
  const avg = (a.fileSizeBytes + b.fileSizeBytes) / 2;
  return diff / avg <= VIDEO_SIZE_TOLERANCE;
}

/** Groups images and videos by perceptual similarity (falling back to
 * metadata fingerprint for videos where a keyframe hash isn't available),
 * then merges results, largest-reclaimable-first. */
export function groupDuplicates(items: MediaInfo[]): DuplicateGroup[] {
  const images = items.filter((m) => m.type === 'image');
  const videos = items.filter((m) => m.type === 'video');

  const groups = [...cluster(images, imagesMatch), ...cluster(videos, videosMatch)];
  groups.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return groups;
}
