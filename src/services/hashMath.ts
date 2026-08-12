/**
 * Pure pixel-math — no native/Skia dependency, so this file is fully
 * unit-testable in plain Jest. Ported from the Flutter app's hashing.dart:
 * dHash for duplicate/near-duplicate detection, Laplacian variance for
 * blur, mean luminance for over/under-exposed shots.
 *
 * All functions here operate on single-channel (grayscale) byte buffers,
 * one byte per pixel, row-major — the decode step (hashing.ts) is
 * responsible for turning a real image into this shape before calling in.
 */

export interface ImageAnalysis {
  dHash: bigint;
  blurScore: number;
  meanLuminance: number;
}

/** ITU-R BT.601 luminance weights — same formula the Dart `image` package's
 * grayscale() uses by default. RGBA -> single-channel grayscale buffer. */
export function toGrayscale(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return gray;
}

/** Box-filter (area-average) downsample — matches Dart's
 * `Interpolation.average` behavior used for both the hash and blur inputs. */
export function boxResizeAverage(
  src: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
): Uint8Array {
  const dst = new Uint8Array(dstWidth * dstHeight);
  for (let oy = 0; oy < dstHeight; oy++) {
    const yStart = Math.floor((oy * srcHeight) / dstHeight);
    const yEnd = Math.max(yStart + 1, Math.floor(((oy + 1) * srcHeight) / dstHeight));
    for (let ox = 0; ox < dstWidth; ox++) {
      const xStart = Math.floor((ox * srcWidth) / dstWidth);
      const xEnd = Math.max(xStart + 1, Math.floor(((ox + 1) * srcWidth) / dstWidth));

      let sum = 0;
      let count = 0;
      for (let y = yStart; y < yEnd && y < srcHeight; y++) {
        for (let x = xStart; x < xEnd && x < srcWidth; x++) {
          sum += src[y * srcWidth + x];
          count++;
        }
      }
      dst[oy * dstWidth + ox] = count === 0 ? 0 : Math.round(sum / count);
    }
  }
  return dst;
}

/** 8x8 dHash (gradient hash): resize to 9x8, compare each pixel to its
 * right neighbor. Returns a full 64-bit value as bigint (not `number` —
 * JS numbers only preserve integer precision to 2^53, which would silently
 * corrupt comparisons whenever a high bit is set). */
export function dHash64(gray9x8: Uint8Array): bigint {
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = gray9x8[y * 9 + x];
      const right = gray9x8[y * 9 + x + 1];
      hash = (hash << 1n) | (left > right ? 1n : 0n);
    }
  }
  return hash;
}

/** Single-pass variance of the Laplacian response.
 *
 * Deliberately does NOT materialise the per-pixel values: the old version
 * pushed them into a `number[]` (a boxed, growable array — ~39k entries for
 * the 200px blur input) and then walked it twice with `reduce`. Multiplied
 * by thousands of assets that was a large amount of short-lived garbage on
 * the scan's hot path. Accumulating sum and sum-of-squares inline gives the
 * identical result with zero allocation.
 *
 * Values here are bounded (|laplacian| <= 1020) and counts are small, so
 * the E[x²]-E[x]² form stays comfortably inside double precision.
 */
export function laplacianVariance(gray: Uint8Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;

  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    const rowUp = row - width;
    const rowDown = row + width;
    for (let x = 1; x < width - 1; x++) {
      const v =
        gray[rowUp + x] + gray[rowDown + x] + gray[row + x - 1] + gray[row + x + 1] - 4 * gray[row + x];
      sum += v;
      sumSq += v * v;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

export function meanLuminance(gray: Uint8Array, width: number, height: number): number {
  if (width === 0 || height === 0) return 0;
  let sum = 0;
  for (let i = 0; i < width * height; i++) sum += gray[i];
  return sum / (width * height);
}

/** Hamming distance between two 64-bit dHashes: number of differing bits.
 * Lower = more similar. 0 = identical hash.
 *
 * Kept for single comparisons and for callers holding raw bigints, but do
 * NOT use this inside the O(n²) clustering loop — bigint values are
 * heap-allocated and every `^`/`&`/`>>` here allocates a fresh one, then
 * the loop runs once per set bit. Measured at 8,726 items (32.2M pairs) it
 * costs ~53s in V8 alone, and Hermes has no bigint fast path at all. Use
 * `splitHash` + `hammingDistance32` for bulk work — same answer, ~200x
 * faster, because it stays in 32-bit integer registers with no allocation.
 */
export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x !== 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

/** Splits a 64-bit dHash into two 32-bit halves as plain numbers, so bulk
 * comparisons can avoid bigint entirely. Do this once per item up front,
 * not once per pair. */
export function splitHash(h: bigint): { hi: number; lo: number } {
  return { hi: Number((h >> 32n) & 0xffffffffn) | 0, lo: Number(h & 0xffffffffn) | 0 };
}

/** Population count of a 32-bit int (SWAR / Hacker's Delight). Branchless,
 * allocation-free, constant 12 ops regardless of how many bits are set. */
export function popcount32(v: number): number {
  v = v - ((v >> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >> 2) & 0x33333333);
  return (((v + (v >> 4)) & 0x0f0f0f0f) * 0x01010101) >> 24;
}

/** Hamming distance over pre-split 32-bit halves. Equivalent to
 * `hammingDistance(a, b)` where a/b were split via `splitHash`. */
export function hammingDistance32(
  aHi: number,
  aLo: number,
  bHi: number,
  bLo: number,
): number {
  return popcount32(aHi ^ bHi) + popcount32(aLo ^ bLo);
}

/** Optional per-sub-stage timing hook. Exists so the profiler can attribute
 * cost to dHash vs blur vs luminance individually without this module
 * having to import the profiler (which would drag native deps into what is
 * otherwise a pure, plain-Jest-testable file) and without maintaining a
 * second copy of this orchestration just for the instrumented path. */
export interface AnalysisHooks {
  onStage?: (stage: 'dHash' | 'blur' | 'luminance', ms: number) => void;
}

/** Orchestrates the full analysis from an already-grayscale buffer: resize
 * to 9x8 for the hash, resize to 200px-wide for blur/luminance — same two
 * resize targets as the Dart version. */
export function analyzeGrayscaleImage(
  gray: Uint8Array,
  width: number,
  height: number,
  hooks?: AnalysisHooks,
): ImageAnalysis {
  const mark = hooks?.onStage;

  let t = Date.now();
  const hashSrc = boxResizeAverage(gray, width, height, 9, 8);
  const dHash = dHash64(hashSrc);
  if (mark) mark('dHash', Date.now() - t);

  const smallHeight = Math.max(1, Math.round((height * 200) / width));
  const small = boxResizeAverage(gray, width, height, 200, smallHeight);

  t = Date.now();
  const blurScore = laplacianVariance(small, 200, smallHeight);
  if (mark) mark('blur', Date.now() - t);

  t = Date.now();
  const luminance = meanLuminance(small, 200, smallHeight);
  if (mark) mark('luminance', Date.now() - t);

  return { dHash, blurScore, meanLuminance: luminance };
}
