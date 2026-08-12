import { quantizeEmbedding, dequantizeEmbedding } from '../ai/embeddingCache';
import { selectAiCandidates, looksLikeScreenshot } from '../ai/candidateSelection';
import { DuplicateGroup } from '../grouping';
import { MAX_AI_CANDIDATES_PER_SCAN, EMBEDDING_DIM } from '../ai/aiConfig';
import type { MediaInfo } from '../../models/MediaInfo';

/** Tests only the pure AI logic — quantisation and candidate selection.
 * Model loading and inference need the native ONNX runtime and are covered
 * by the on-device benchmark instead. */

function img(id: string, o: Partial<MediaInfo> = {}): MediaInfo {
  return {
    id,
    filePath: `/fake/${id}.jpg`,
    type: 'image',
    fileSizeBytes: 1000,
    modified: new Date(0),
    width: 1000,
    height: 1000,
    durationSeconds: 0,
    dHash: 0n,
    blurScore: 200,
    meanLuminance: 128,
    ...o,
  };
}

function randomUnitVector(seed: number, dim = EMBEDDING_DIM): Float32Array {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const v = new Float32Array(dim);
  let sum = 0;
  for (let i = 0; i < dim; i++) {
    v[i] = next() * 2 - 1;
    sum += v[i] * v[i];
  }
  const norm = Math.sqrt(sum);
  for (let i = 0; i < dim; i++) v[i] /= norm;
  return v;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

describe('embedding quantisation', () => {
  it('round-trips without meaningfully changing similarity', () => {
    // Storing float32 would cost 4KB/asset (~36MB for 9k assets). int8 costs
    // 1KB. That is only acceptable if the error stays far below the 0.95
    // merge threshold — otherwise storage savings would change decisions.
    for (let seed = 1; seed <= 20; seed++) {
      const v = randomUnitVector(seed);
      const round = dequantizeEmbedding(quantizeEmbedding(v));
      const self = cosine(v, round);
      // Per-vector max-abs scaling puts the round-trip error ~2 orders of
      // magnitude below the 0.95 merge threshold, so storing int8 instead of
      // float32 (4x smaller) cannot change a grouping decision.
      expect(self).toBeGreaterThan(0.9999);
    }
  });

  it('preserves relative similarity between two vectors', () => {
    const a = randomUnitVector(7);
    const b = randomUnitVector(99);
    const exact = cosine(a, b);
    const approx = cosine(
      dequantizeEmbedding(quantizeEmbedding(a)),
      dequantizeEmbedding(quantizeEmbedding(b)),
    );
    expect(Math.abs(exact - approx)).toBeLessThan(0.002);
  });

  it('returns a unit vector after dequantisation', () => {
    const round = dequantizeEmbedding(quantizeEmbedding(randomUnitVector(3)));
    let sum = 0;
    for (const x of round) sum += x * x;
    expect(Math.sqrt(sum)).toBeCloseTo(1, 5);
  });
});

describe('screenshot heuristic', () => {
  const screenAspect = 1080 / 2400;

  it('matches images with the screen aspect ratio', () => {
    expect(looksLikeScreenshot(img('a', { width: 1080, height: 2400 }), screenAspect)).toBe(true);
  });

  it('matches the rotated (landscape) orientation too', () => {
    expect(looksLikeScreenshot(img('b', { width: 2400, height: 1080 }), screenAspect)).toBe(true);
  });

  it('does not match ordinary camera aspect ratios', () => {
    expect(looksLikeScreenshot(img('c', { width: 4000, height: 3000 }), screenAspect)).toBe(false);
  });

  it('does not match videos or zero-dimension items', () => {
    expect(looksLikeScreenshot(img('d', { type: 'video', width: 1080, height: 2400 }), screenAspect)).toBe(false);
    expect(looksLikeScreenshot(img('e', { width: 0, height: 0 }), screenAspect)).toBe(false);
  });
});

describe('candidate selection', () => {
  const screenAspect = 1080 / 2400;

  it('always includes members of existing duplicate groups first', () => {
    const a = img('a', { dHash: 1n });
    const b = img('b', { dHash: 2n });
    const lonely = img('lonely', { dHash: 0xffffffffffffn });
    const groups = [new DuplicateGroup([a, b])];

    const { candidates } = selectAiCandidates([a, b, lonely], groups, screenAspect);
    const ids = candidates.map((c) => c.media.id);
    expect(ids.slice(0, 2).sort()).toEqual(['a', 'b']);
    expect(candidates[0].reason).toBe('AI_SIMILAR_GROUP');
  });

  it('picks up near-miss pairs that dHash grouping just missed', () => {
    // Distance 10: outside the grouping threshold of 8, inside the AI
    // near-miss band — exactly where crops and rotations land.
    const a = img('a', { dHash: 0n });
    const b = img('b', { dHash: 0b1111111111n });
    const { candidates } = selectAiCandidates([a, b], [], screenAspect);
    expect(candidates.map((c) => c.media.id).sort()).toEqual(['a', 'b']);
    expect(candidates.every((c) => c.reason === 'AI_NEAR_MISS')).toBe(true);
  });

  it('does NOT select images that are far apart and ungrouped', () => {
    // The whole design goal: do not spend inference where cheap signals are
    // already confident.
    const a = img('a', { dHash: 0n, width: 4000, height: 3000 });
    const b = img('b', { dHash: 0xffffffffffffffffn, width: 4000, height: 3000 });
    const { candidates } = selectAiCandidates([a, b], [], screenAspect);
    expect(candidates).toHaveLength(0);
  });

  it('caps the candidate set and reports that it capped', () => {
    const many = Array.from({ length: MAX_AI_CANDIDATES_PER_SCAN + 50 }, (_, i) =>
      img(`s${i}`, { width: 1080, height: 2400, dHash: BigInt(i) << 20n }),
    );
    const result = selectAiCandidates(many, [], screenAspect);
    expect(result.candidates.length).toBe(MAX_AI_CANDIDATES_PER_SCAN);
    expect(result.cappedAt).toBe(MAX_AI_CANDIDATES_PER_SCAN);
    expect(result.consideredCount).toBeGreaterThan(MAX_AI_CANDIDATES_PER_SCAN);
  });

  it('never selects an asset twice', () => {
    const a = img('a', { dHash: 1n, width: 1080, height: 2400, blurScore: 1 });
    const b = img('b', { dHash: 2n, width: 1080, height: 2400, blurScore: 1 });
    const groups = [new DuplicateGroup([a, b])];
    const { candidates } = selectAiCandidates([a, b], groups, screenAspect);
    expect(new Set(candidates.map((c) => c.media.id)).size).toBe(candidates.length);
  });

  it('skips assets with no file path, which cannot be decoded', () => {
    const a = img('a', { dHash: 1n, filePath: null });
    const b = img('b', { dHash: 2n });
    const groups = [new DuplicateGroup([a, b])];
    const { candidates } = selectAiCandidates([a, b], groups, screenAspect);
    expect(candidates.map((c) => c.media.id)).toEqual(['b']);
  });
});
