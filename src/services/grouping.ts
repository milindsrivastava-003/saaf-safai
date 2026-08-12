import type { MediaInfo } from '../models/MediaInfo';
import { hammingDistance32, splitHash } from './hashMath';

export const DUPLICATE_HAMMING_THRESHOLD = 8;
export const VIDEO_KEYFRAME_HAMMING_THRESHOLD = 10;
export const VIDEO_DURATION_TOLERANCE_SECONDS = 2;
export const VIDEO_SIZE_TOLERANCE = 0.05;

export class DuplicateGroup {
  photos: MediaInfo[];

  // Both derived values are memoised because `photos` is fixed at
  // construction. They are read from render selectors (`totalReclaimableBytes`
  // sums `reclaimableBytes` over every group on each store change) and from
  // the sort in `groupDuplicates`, which evaluates the getter O(g log g)
  // times. Unmemoised, each of those reads copied and re-sorted the group's
  // photos — recomputing an answer that cannot change.
  private _keeper: MediaInfo | null = null;
  private _reclaimable: number | null = null;

  constructor(photos: MediaInfo[]) {
    this.photos = photos;
  }

  get suggestedKeeper(): MediaInfo {
    if (this._keeper) return this._keeper;
    // Highest resolution wins; ties broken by sharper (higher blur score).
    let best = this.photos[0];
    for (let i = 1; i < this.photos.length; i++) {
      const c = this.photos[i];
      const resC = c.width * c.height;
      const resBest = best.width * best.height;
      if (resC > resBest || (resC === resBest && (c.blurScore ?? 0) > (best.blurScore ?? 0))) {
        best = c;
      }
    }
    this._keeper = best;
    return best;
  }

  get reclaimableBytes(): number {
    if (this._reclaimable != null) return this._reclaimable;
    const keeper = this.suggestedKeeper;
    let sum = 0;
    for (const p of this.photos) {
      if (p.id !== keeper.id) sum += p.fileSizeBytes;
    }
    this._reclaimable = sum;
    return sum;
  }
}

/** Yields to the JS event loop so the UI stays responsive during the O(n²)
 * comparison loop. Deliberately time-based rather than every-N-iterations:
 * the inner loop shrinks as `i` grows, so a fixed iteration count yields
 * wildly uneven chunks (the first chunk is n times heavier than the last)
 * and can block the UI thread for seconds at the start of a large scan. */
const YIELD_EVERY_MS = 16;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Pre-split 64-bit dHashes into 32-bit halves, held in flat typed arrays.
 *
 * This is the single most important detail for scan speed at scale. The
 * comparison count is quadratic (8,726 images => 32.2M pairs), so anything
 * done *per pair* is multiplied 32 million times. Reading `.dHash` off an
 * object and doing bigint arithmetic there costs ~200x more than reading
 * two ints out of an Int32Array and popcounting them — measured at ~53s vs
 * ~0.3s for this exact workload. Splitting once per item (n) instead of per
 * pair (n²) is what makes that possible.
 *
 * `has[i] === 0` marks an item with no usable hash, so the inner loop can
 * reject it with an integer test instead of a null check on a property.
 */
interface HashTable {
  hi: Int32Array;
  lo: Int32Array;
  has: Uint8Array;
}

function buildHashTable(items: MediaInfo[]): HashTable {
  const n = items.length;
  const hi = new Int32Array(n);
  const lo = new Int32Array(n);
  const has = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const h = items[i].dHash;
    if (h == null) continue;
    const parts = splitHash(h);
    hi[i] = parts.hi;
    lo[i] = parts.lo;
    has[i] = 1;
  }
  return { hi, lo, has };
}

/**
 * Splits `totalBits` into `blocks` parts as evenly as possible.
 * splitBits(32, 5) -> [7, 7, 6, 6, 6]
 */
function splitBits(totalBits: number, blocks: number): number[] {
  const base = Math.floor(totalBits / blocks);
  const extra = totalBits % blocks;
  return Array.from({ length: blocks }, (_, i) => base + (i < extra ? 1 : 0));
}

interface BlockSpec {
  /** Which 32-bit half this block lives in. Blocks never straddle the
   * boundary, which keeps extraction to a shift and a mask on one int. */
  high: boolean;
  shift: number;
  mask: number;
}

/**
 * Block layout for multi-index hashing at a given Hamming threshold.
 *
 * Pigeonhole: if two hashes differ in at most T bits and the hash is cut
 * into B > T blocks, those T differing bits can touch at most T blocks, so
 * at least one block must be *identical*. Indexing every block therefore
 * yields a candidate set that is guaranteed to contain every true match —
 * this is an exact filter, not an approximation, so results are identical
 * to comparing all pairs.
 */
function blockLayout(threshold: number): BlockSpec[] {
  const blocks = threshold + 1;
  const lowCount = Math.ceil(blocks / 2);
  const highCount = blocks - lowCount;

  const specs: BlockSpec[] = [];
  let shift = 0;
  for (const size of splitBits(32, lowCount)) {
    specs.push({ high: false, shift, mask: (1 << size) - 1 });
    shift += size;
  }
  shift = 0;
  for (const size of splitBits(32, highCount)) {
    specs.push({ high: true, shift, mask: (1 << size) - 1 });
    shift += size;
  }
  return specs;
}

/**
 * Clusters items whose 64-bit hashes are within `threshold` bits, using
 * multi-index hashing instead of comparing every pair.
 *
 * Comparing all pairs is quadratic: at ~7,300 images that is ~27M
 * comparisons, measured at ~30s on-device even after the per-comparison
 * cost was cut ~200x — the count itself is the problem, not the cost of
 * each one. Bucketing by exact-matching blocks cuts the candidate set by
 * roughly an order of magnitude while provably keeping every real match
 * (see blockLayout).
 *
 * Candidates are still verified with the full Hamming distance, so the
 * blocks only ever *propose* pairs; they never decide one.
 */
async function clusterByHash(
  items: MediaInfo[],
  threshold: number,
  union: (a: number, b: number) => void,
): Promise<void> {
  const n = items.length;
  if (n === 0) return;

  const table = buildHashTable(items);
  const specs = blockLayout(threshold);

  // One bucket map per block position: block value -> item indices.
  const buckets: Map<number, number[]>[] = specs.map(() => new Map());
  for (let i = 0; i < n; i++) {
    if (table.has[i] === 0) continue;
    for (let b = 0; b < specs.length; b++) {
      const spec = specs[b];
      const half = spec.high ? table.hi[i] : table.lo[i];
      const key = (half >>> spec.shift) & spec.mask;
      const bucket = buckets[b].get(key);
      if (bucket) bucket.push(i);
      else buckets[b].set(key, [i]);
    }
  }

  // `seen` is a stamp array rather than a Set: an item can be proposed by
  // several blocks at once, and re-allocating a Set per item would cost
  // more than the comparisons it saves.
  const seen = new Int32Array(n).fill(-1);
  let lastYield = Date.now();

  for (let i = 0; i < n; i++) {
    if (table.has[i] === 0) continue;

    for (let b = 0; b < specs.length; b++) {
      const spec = specs[b];
      const half = spec.high ? table.hi[i] : table.lo[i];
      const key = (half >>> spec.shift) & spec.mask;
      const bucket = buckets[b].get(key);
      if (!bucket) continue;

      for (const j of bucket) {
        // Only look forward: every pair is proposed from both sides, so
        // handling j > i alone covers each pair exactly once.
        if (j <= i || seen[j] === i) continue;
        seen[j] = i;
        if (hammingDistance32(table.hi[i], table.lo[i], table.hi[j], table.lo[j]) <= threshold) {
          union(i, j);
        }
      }
    }

    if (Date.now() - lastYield >= YIELD_EVERY_MS) {
      await tick();
      lastYield = Date.now();
    }
  }
}

async function cluster(
  items: MediaInfo[],
  isDuplicate: (a: number, b: number, t: HashTable, items: MediaInfo[]) => boolean,
): Promise<DuplicateGroup[]> {
  const n = items.length;
  const table = buildHashTable(items);
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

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

  let lastYield = Date.now();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (isDuplicate(i, j, table, items)) union(i, j);
    }
    if (Date.now() - lastYield >= YIELD_EVERY_MS) {
      await tick();
      lastYield = Date.now();
    }
  }

  const clusters = new Map<number, MediaInfo[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root)!.push(items[i]);
  }

  return [...clusters.values()].filter((g) => g.length > 1).map((g) => new DuplicateGroup(g));
}

function videosMatch(i: number, j: number, t: HashTable, items: MediaInfo[]): boolean {
  const a = items[i];
  const b = items[j];
  if (t.has[i] === 1 && t.has[j] === 1) {
    if (hammingDistance32(t.hi[i], t.lo[i], t.hi[j], t.lo[j]) > VIDEO_KEYFRAME_HAMMING_THRESHOLD) {
      return false;
    }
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

/** Union-find over item indices, shared by both clustering strategies. */
function makeUnionFind(n: number) {
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  function find(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }

  return {
    find,
    union(a: number, b: number): void {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    },
  };
}

function collectGroups(items: MediaInfo[], find: (i: number) => number): DuplicateGroup[] {
  const clusters = new Map<number, MediaInfo[]>();
  for (let i = 0; i < items.length; i++) {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root)!.push(items[i]);
  }
  return [...clusters.values()].filter((g) => g.length > 1).map((g) => new DuplicateGroup(g));
}

async function clusterImages(images: MediaInfo[]): Promise<DuplicateGroup[]> {
  const uf = makeUnionFind(images.length);
  await clusterByHash(images, DUPLICATE_HAMMING_THRESHOLD, uf.union);
  return collectGroups(images, uf.find);
}

export async function groupDuplicates(items: MediaInfo[]): Promise<DuplicateGroup[]> {
  const images = items.filter((m) => m.type === 'image');
  const videos = items.filter((m) => m.type === 'video');

  // Images match purely on hash distance, so they can use the indexed
  // (sub-quadratic) path. Videos deliberately stay on the exhaustive path:
  // their rule falls back to duration/resolution/size metadata whenever
  // either side lacks a keyframe hash, and those pairs share no hash block
  // to be found by — an index would silently miss them. Videos are also a
  // small minority of a typical library, so the quadratic cost is minor.
  const groups = [...(await clusterImages(images)), ...(await cluster(videos, videosMatch))];
  groups.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return groups;
}
