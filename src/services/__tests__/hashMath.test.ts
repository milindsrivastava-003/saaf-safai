import {
  toGrayscale,
  boxResizeAverage,
  dHash64,
  laplacianVariance,
  meanLuminance,
  hammingDistance,
  analyzeGrayscaleImage,
} from '../hashMath';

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
