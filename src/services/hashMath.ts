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

export function laplacianVariance(gray: Uint8Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;

  const values: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const center = gray[y * width + x];
      const up = gray[(y - 1) * width + x];
      const down = gray[(y + 1) * width + x];
      const left = gray[y * width + x - 1];
      const right = gray[y * width + x + 1];
      values.push(up + down + left + right - 4 * center);
    }
  }

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) * (v - mean), 0) / values.length;
  return variance;
}

export function meanLuminance(gray: Uint8Array, width: number, height: number): number {
  if (width === 0 || height === 0) return 0;
  let sum = 0;
  for (let i = 0; i < width * height; i++) sum += gray[i];
  return sum / (width * height);
}

/** Hamming distance between two 64-bit dHashes: number of differing bits.
 * Lower = more similar. 0 = identical hash. */
export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x !== 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

/** Orchestrates the full analysis from an already-grayscale buffer: resize
 * to 9x8 for the hash, resize to 200px-wide for blur/luminance — same two
 * resize targets as the Dart version. */
export function analyzeGrayscaleImage(gray: Uint8Array, width: number, height: number): ImageAnalysis {
  const hashSrc = boxResizeAverage(gray, width, height, 9, 8);
  const dHash = dHash64(hashSrc);

  const smallHeight = Math.max(1, Math.round((height * 200) / width));
  const small = boxResizeAverage(gray, width, height, 200, smallHeight);
  const blurScore = laplacianVariance(small, 200, smallHeight);
  const luminance = meanLuminance(small, 200, smallHeight);

  return { dHash, blurScore, meanLuminance: luminance };
}
