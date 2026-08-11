import type { MediaInfo } from '../models/MediaInfo';
import { hammingDistance } from './hashMath';

export const DUPLICATE_HAMMING_THRESHOLD = 8;
export const VIDEO_KEYFRAME_HAMMING_THRESHOLD = 10;
export const VIDEO_DURATION_TOLERANCE_SECONDS = 2;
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

/** Yields to the JS event loop so the UI stays responsive during the O(n²)
 * comparison loop. Called every YIELD_EVERY outer iterations. */
const YIELD_EVERY = 200;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

async function cluster(
  items: MediaInfo[],
  isDuplicate: (a: MediaInfo, b: MediaInfo) => boolean,
): Promise<DuplicateGroup[]> {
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
    if (i % YIELD_EVERY === 0) await tick();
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
  if (a.dHash != null && b.dHash != null) {
    if (hammingDistance(a.dHash, b.dHash) > VIDEO_KEYFRAME_HAMMING_THRESHOLD) return false;
    const durationKnown = a.durationSeconds > 0 && b.durationSeconds > 0;
    if (durationKnown) {
      return Math.abs(a.durationSeconds - b.durationSeconds) <= VIDEO_DURATION_TOLERANCE_SECONDS;
    }
    if (a.fileSizeBytes > 0 && b.fileSizeBytes > 0) {
      const diff = Math.abs(a.fileSizeBytes - b.fileSizeBytes);
      const avg = (a.fileSizeBytes + b.fileSizeBytes) / 2;
      return diff / avg <= VIDEO_SIZE_TOLERANCE * 4;
    }
    return true;
  }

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

export async function groupDuplicates(items: MediaInfo[]): Promise<DuplicateGroup[]> {
  const images = items.filter((m) => m.type === 'image');
  const videos = items.filter((m) => m.type === 'video');

  const groups = [...(await cluster(images, imagesMatch)), ...(await cluster(videos, videosMatch))];
  groups.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return groups;
}
