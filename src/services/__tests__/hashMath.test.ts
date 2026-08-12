import {
  toGrayscale,
  boxResizeAverage,
  dHash64,
  laplacianVariance,
  meanLuminance,
  hammingDistance,
  analyzeGrayscaleImage,
  popcount32,
  splitHash,
  hammingDistance32,
} from '../hashMath';

/** Reference implementation of variance over an explicit array — the shape
 * laplacianVariance used before it was rewritten to accumulate in a single
 * pass. Kept here purely so the optimised version can be proved equivalent
 * rather than assumed to be. */
function referenceLaplacianVariance(gray: Uint8Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;
  const values: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const center = gray[y * width + x];
      values.push(
        gray[(y - 1) * width + x] +
          gray[(y + 1) * width + x] +
          gray[y * width + x - 1] +
          gray[y * width + x + 1] -
          4 * center,
      );
    }
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((sum, v) => sum + (v - mean) * (v - mean), 0) / values.length;
}

describe('popcount32 / hammingDistance32 (the bulk-comparison fast path)', () => {
  it('popcount32 matches a naive bit count across edge cases', () => {
    const naive = (v: number) => {
      let c = 0;
      for (let i = 0; i < 32; i++) if ((v >>> i) & 1) c++;
      return c;
    };
    const cases = [0, 1, 2, 0xffffffff | 0, 0x80000000 | 0, -1, 0x0f0f0f0f, 0xdeadbeef | 0, 12345678];
    for (const v of cases) {
      expect(popcount32(v)).toBe(naive(v));
    }
  });

  it('agrees with the bigint hammingDistance for random 64-bit hashes', () => {
    // Deterministic pseudo-random so a failure is reproducible.
    let seed = 987654321;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let i = 0; i < 500; i++) {
      const a = (BigInt(next()) << 33n) | BigInt(next());
      const b = (BigInt(next()) << 33n) | BigInt(next());
      const sa = splitHash(a);
      const sb = splitHash(b);
      expect(hammingDistance32(sa.hi, sa.lo, sb.hi, sb.lo)).toBe(hammingDistance(a, b));
    }
  });

  it('handles the high bit (bit 63) identically to the bigint version', () => {
    const a = 1n << 63n;
    const b = 0n;
    const sa = splitHash(a);
    const sb = splitHash(b);
    expect(hammingDistance32(sa.hi, sa.lo, sb.hi, sb.lo)).toBe(1);
    expect(hammingDistance32(sa.hi, sa.lo, sb.hi, sb.lo)).toBe(hammingDistance(a, b));
  });

  it('is 0 for identical hashes and 64 for full inversion', () => {
    const a = 0xdeadbeefcafef00dn;
    const inv = a ^ 0xffffffffffffffffn;
    const sa = splitHash(a);
    const si = splitHash(inv);
    expect(hammingDistance32(sa.hi, sa.lo, sa.hi, sa.lo)).toBe(0);
    expect(hammingDistance32(sa.hi, sa.lo, si.hi, si.lo)).toBe(64);
  });
});

describe('hammingDistance', () => {
  it('is 0 for identical hashes', () => {
    expect(hammingDistance(0n, 0n)).toBe(0);
    expect(hammingDistance(12345n, 12345n)).toBe(0);
  });

  it('counts differing bits correctly', () => {
    expect(hammingDistance(0b1010n, 0b0000n)).toBe(2);
    expect(hammingDistance(0b1111n, 0b0000n)).toBe(4);
  });

  it('handles the high bit (bit 63) without sign/overflow issues', () => {
    // This exact case was a real bug in the Dart port: a signed 64-bit
    // right-shift on a value with bit 63 set never terminates. bigint has
    // no sign-shift ambiguity, but the test pins the behavior regardless.
    const highBit = 1n << 63n;
    expect(hammingDistance(highBit, 0n)).toBe(1);
    expect(hammingDistance(highBit, highBit)).toBe(0);
  });
});

describe('toGrayscale', () => {
  it('applies BT.601 luminance weights', () => {
    // pure red, pure green, pure blue, white
    const rgba = new Uint8Array([
      255, 0, 0, 255, //
      0, 255, 0, 255, //
      0, 0, 255, 255, //
      255, 255, 255, 255,
    ]);
    const gray = toGrayscale(rgba, 4, 1);
    expect(gray[0]).toBe(Math.round(0.299 * 255));
    expect(gray[1]).toBe(Math.round(0.587 * 255));
    expect(gray[2]).toBe(Math.round(0.114 * 255));
    expect(gray[3]).toBe(255);
  });
});

describe('boxResizeAverage', () => {
  it('averages a 4x4 buffer down to 2x2 exactly', () => {
    // prettier-ignore
    const src = new Uint8Array([
      0, 0, 10, 10,
      0, 0, 10, 10,
      20, 20, 30, 30,
      20, 20, 30, 30,
    ]);
    const dst = boxResizeAverage(src, 4, 4, 2, 2);
    expect(Array.from(dst)).toEqual([0, 10, 20, 30]);
  });

  it('produces the requested output dimensions', () => {
    const src = new Uint8Array(100 * 80).fill(128);
    const dst = boxResizeAverage(src, 100, 80, 9, 8);
    expect(dst.length).toBe(9 * 8);
  });
});

describe('dHash64', () => {
  it('gives identical hashes for identical inputs (distance 0)', () => {
    const a = new Uint8Array(72).map((_, i) => (i * 7) % 256);
    const b = a.slice();
    expect(dHash64(a)).toBe(dHash64(b));
    expect(hammingDistance(dHash64(a), dHash64(b))).toBe(0);
  });

  it('gives a low Hamming distance for a near-duplicate (small local change)', () => {
    const a = new Uint8Array(72);
    for (let i = 0; i < 72; i++) a[i] = (i * 3) % 256;
    const b = a.slice();
    b[40] = Math.min(255, b[40] + 2); // one small perturbation

    const dist = hammingDistance(dHash64(a), dHash64(b));
    expect(dist).toBeLessThanOrEqual(4);
  });

  it('gives a high Hamming distance for very different images', () => {
    const a = new Uint8Array(72).fill(0);
    const b = new Uint8Array(72);
    // strong checkerboard, maximally different gradient pattern from `a`
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) b[y * 9 + x] = (x + y) % 2 === 0 ? 255 : 0;
    }
    const dist = hammingDistance(dHash64(a), dHash64(b));
    expect(dist).toBeGreaterThan(8);
  });
});

describe('laplacianVariance', () => {
  it('is (near) zero for a flat/uniform image', () => {
    const gray = new Uint8Array(20 * 20).fill(128);
    expect(laplacianVariance(gray, 20, 20)).toBe(0);
  });

  it('is high for a high-frequency checkerboard pattern', () => {
    const w = 20;
    const h = 20;
    const gray = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) gray[y * w + x] = (x + y) % 2 === 0 ? 255 : 0;
    }
    expect(laplacianVariance(gray, w, h)).toBeGreaterThan(1000);
  });

  it('matches the reference two-pass implementation on varied inputs', () => {
    // The single-pass rewrite exists to avoid allocating a large boxed
    // array per image on the scan's hot path; it must not change results.
    let seed = 24680;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);

    const inputs: { w: number; h: number; fill: (i: number) => number }[] = [
      { w: 8, h: 8, fill: () => 128 },                       // flat
      { w: 16, h: 12, fill: (i) => (i % 2 === 0 ? 0 : 255) }, // checkerboard
      { w: 20, h: 15, fill: () => next() % 256 },             // noise
      { w: 32, h: 4, fill: (i) => (i * 7) % 256 },            // gradient, wide
      { w: 3, h: 3, fill: () => 200 },                        // minimum size
    ];

    for (const { w, h, fill } of inputs) {
      const g = new Uint8Array(w * h);
      for (let i = 0; i < g.length; i++) g[i] = fill(i);
      expect(laplacianVariance(g, w, h)).toBeCloseTo(referenceLaplacianVariance(g, w, h), 6);
    }
  });

  it('is never negative even on a perfectly flat image', () => {
    // The E[x^2]-E[x]^2 form can go very slightly negative from float error;
    // a negative "blur score" would be nonsense to compare against a
    // threshold, so it is clamped.
    const g = new Uint8Array(64).fill(77);
    expect(laplacianVariance(g, 8, 8)).toBeGreaterThanOrEqual(0);
  });

  it('returns 0 for images too small to compute a Laplacian', () => {
    expect(laplacianVariance(new Uint8Array(4), 2, 2)).toBe(0);
  });
});

describe('meanLuminance', () => {
  it('is 255 for an all-white buffer', () => {
    expect(meanLuminance(new Uint8Array(100).fill(255), 10, 10)).toBe(255);
  });

  it('is 0 for an all-black buffer', () => {
    expect(meanLuminance(new Uint8Array(100).fill(0), 10, 10)).toBe(0);
  });

  it('averages correctly for a mixed buffer', () => {
    const gray = new Uint8Array(4);
    gray.set([0, 0, 255, 255]);
    expect(meanLuminance(gray, 4, 1)).toBe(127.5);
  });
});

describe('analyzeGrayscaleImage', () => {
  it('identical images produce identical hashes and zero blur difference', () => {
    const w = 50;
    const h = 40;
    const gray = new Uint8Array(w * h).map((_, i) => (i * 13) % 256);

    const a = analyzeGrayscaleImage(gray, w, h);
    const b = analyzeGrayscaleImage(gray.slice(), w, h);

    expect(a.dHash).toBe(b.dHash);
    expect(a.blurScore).toBe(b.blurScore);
    expect(a.meanLuminance).toBe(b.meanLuminance);
  });

  it('a sharp (high-frequency) image scores higher blur variance than a flat one', () => {
    const w = 50;
    const h = 40;

    const flat = new Uint8Array(w * h).fill(128);
    const sharp = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) sharp[y * w + x] = (x + y) % 2 === 0 ? 255 : 0;
    }

    const flatResult = analyzeGrayscaleImage(flat, w, h);
    const sharpResult = analyzeGrayscaleImage(sharp, w, h);

    expect(sharpResult.blurScore).toBeGreaterThan(flatResult.blurScore);
  });
});
