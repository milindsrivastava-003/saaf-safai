import { Skia, ColorType, AlphaType, FilterMode, MipmapMode } from '@shopify/react-native-skia';
import * as FileSystem from 'expo-file-system/legacy';
import { analyzeGrayscaleImage, toGrayscale, type ImageAnalysis } from './hashMath';
import { profiler } from './scanProfiler';

export type { ImageAnalysis } from './hashMath';
export { hammingDistance } from './hashMath';

export interface DecodedImageAnalysis extends ImageAnalysis {
  width: number;
  height: number;
}

/**
 * Longest edge (px) that pixels are ever read back at.
 *
 * Nothing downstream needs more: the dHash is computed from a 9x8 box
 * resize and blur/luminance from a 200px-wide one, so any input above a
 * couple hundred pixels is thrown away immediately. Reading back full
 * resolution was pure waste — and expensive waste, because cost is
 * quadratic in the long edge:
 *
 *   256x192   ->   0.2 MB readback,   ~6ms of JS pixel math
 *   4000x3000 ->  48.0 MB readback,  ~75ms of JS pixel math
 *
 * At concurrency 6 the full-res path meant up to ~288 MB of simultaneous
 * pixel buffers, which is an OOM/GC cliff on a real device, and its JS math
 * ran as one uninterruptible synchronous block (see the note on the
 * scan's timeout handling in galleryScanner).
 *
 * 256 matches the width the image thumbnail path already resizes to, so
 * blur scores stay comparable between the fast path and this fallback —
 * previously they were not, since the fallback measured blur on full-res
 * pixels while the normal path measured it on a 256px thumbnail.
 */
const MAX_ANALYSIS_EDGE = 256;

/**
 * Cap for the base64 fallback decode path. That path materialises the whole
 * file as a JS string, then a second string, then walks it byte-by-byte —
 * for a 50 MB file that is ~117 MB of strings and 50M charCodeAt calls on
 * the JS thread. Worth doing for a small file Skia's URI loader fumbled;
 * never worth doing for a large one, where it is far more likely to wedge
 * the scan than to rescue a single hash.
 */
const MAX_BASE64_FALLBACK_BYTES = 12 * 1024 * 1024;

/**
 * Tries every available method to get a Skia image object from a URI:
 * 1. Skia.Data.fromURI  (fast path — direct file load)
 * 2. FileSystem base64  (fallback — some PNGs/unusual formats that Skia's URI
 *    loader rejects can still be decoded when fed as raw bytes), but only
 *    for files small enough that the string churn is affordable.
 * Returns null only if both paths fail.
 */
async function loadSkiaImage(uri: string) {
  // --- path 1: Skia URI loader ---
  try {
    const data = await Skia.Data.fromURI(uri);
    if (data) {
      const img = Skia.Image.MakeImageFromEncoded(data);
      if (img) return img;
    }
  } catch {}

  // --- path 2: raw bytes via FileSystem (size-capped) ---
  try {
    const filePath = uri.startsWith('file://') ? uri.slice(7) : uri;

    // Size check is advisory: only a *confirmed* oversized file is refused.
    // If stat fails (SAF content:// URIs don't always support it) we still
    // attempt the decode — an unknown size must not silently disable the
    // fallback that exists to rescue exactly these awkward files.
    let sizeBytes: number | null = null;
    try {
      const stat = await FileSystem.getInfoAsync(filePath);
      if (stat.exists && !stat.isDirectory) sizeBytes = stat.size ?? null;
    } catch {}

    if (sizeBytes != null && sizeBytes > MAX_BASE64_FALLBACK_BYTES) {
      console.warn(
        `[hashing] skipping base64 fallback for ${uri}: ${(sizeBytes / 1024 / 1024).toFixed(1)}MB ` +
          `exceeds ${MAX_BASE64_FALLBACK_BYTES / 1024 / 1024}MB cap`,
      );
      return null;
    }

    const b64 = await FileSystem.readAsStringAsync(filePath, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const skData = Skia.Data.fromBytes(bytes);
    const img = Skia.Image.MakeImageFromEncoded(skData);
    if (img) return img;
  } catch {}

  return null;
}

interface ReadbackResult {
  pixels: Uint8Array;
  width: number;
  height: number;
}

/**
 * Renders an already-decoded image to an exact square at `size`, returning
 * RGBA bytes. Used to produce the AI model's input tensor.
 *
 * Critically, this reuses the SkImage the hashing pipeline already decoded.
 * The alternative — handing the AI layer a file path and letting it decode
 * again — would mean a second full decode per asset on a path where decode
 * is already the dominant cost. One decode now feeds dHash, blur,
 * luminance and the model.
 *
 * Stretches rather than centre-crops: a crop discards image content, and
 * two photos that differ only outside the crop would embed identically.
 * Aspect distortion is consistent across all assets, so it affects every
 * embedding the same way and does not bias similarity comparisons.
 */
export function readSquareRgba(
  image: ReturnType<typeof Skia.Image.MakeImageFromEncoded>,
  size: number,
): Uint8Array | null {
  if (!image) return null;
  const srcW = image.width();
  const srcH = image.height();
  if (srcW === 0 || srcH === 0) return null;

  const surface = Skia.Surface.MakeOffscreen(size, size);
  if (!surface) return null;

  try {
    const canvas = surface.getCanvas();
    canvas.drawImageRectOptions(
      image,
      Skia.XYWHRect(0, 0, srcW, srcH),
      Skia.XYWHRect(0, 0, size, size),
      FilterMode.Linear,
      MipmapMode.None,
    );
    surface.flush();

    const snapshot = surface.makeImageSnapshot();
    const pixels = snapshot.readPixels(0, 0, {
      width: size,
      height: size,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    }) as Uint8Array | null;
    snapshot.dispose();
    return pixels;
  } finally {
    surface.dispose();
  }
}

/**
 * Decodes a file and returns the model-input square, without redoing any of
 * the hashing work. Used by the AI enhancement pass, which runs after the
 * scan and therefore no longer has the original SkImage in hand.
 */
export async function decodeToSquareRgba(uri: string, size: number): Promise<Uint8Array | null> {
  const image = await loadSkiaImage(uri);
  if (!image) return null;
  try {
    return readSquareRgba(image, size);
  } finally {
    image.dispose();
  }
}

/**
 * Reads pixels back at no more than MAX_ANALYSIS_EDGE on the long edge,
 * letting Skia do the downscale natively (on the GPU/native side) rather
 * than pulling megabytes into JS and shrinking them there.
 *
 * Falls back to a direct full-res readback only if the offscreen surface
 * can't be created — better a slow hash than no hash — and that fallback is
 * itself bounded by the caller refusing absurd dimensions.
 */
function readPixelsBounded(image: ReturnType<typeof Skia.Image.MakeImageFromEncoded>): ReadbackResult | null {
  if (!image) return null;

  const srcW = image.width();
  const srcH = image.height();
  if (srcW === 0 || srcH === 0) return null;

  const scale = Math.min(1, MAX_ANALYSIS_EDGE / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  const info = {
    width: dstW,
    height: dstH,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  };

  // Already small enough — read directly, no surface needed.
  if (scale === 1) {
    const pixels = profiler.timeSync(
      'readPixels',
      () => image.readPixels(0, 0, info) as Uint8Array | null,
    );
    return pixels ? { pixels, width: dstW, height: dstH } : null;
  }

  const surface = profiler.timeSync('downscale', () => Skia.Surface.MakeOffscreen(dstW, dstH));
  if (!surface) {
    console.warn(`[hashing] MakeOffscreen(${dstW}x${dstH}) failed, falling back to full-res readback`);
    const pixels = profiler.timeSync(
      'readPixels',
      () =>
        image.readPixels(0, 0, {
          width: srcW,
          height: srcH,
          colorType: ColorType.RGBA_8888,
          alphaType: AlphaType.Unpremul,
        }) as Uint8Array | null,
    );
    return pixels ? { pixels, width: srcW, height: srcH } : null;
  }

  try {
    profiler.timeSync('downscale', () => {
      const canvas = surface.getCanvas();
      canvas.drawImageRectOptions(
        image,
        Skia.XYWHRect(0, 0, srcW, srcH),
        Skia.XYWHRect(0, 0, dstW, dstH),
        FilterMode.Linear,
        MipmapMode.None,
      );
      surface.flush();
    });

    const snapshot = surface.makeImageSnapshot();
    const pixels = profiler.timeSync(
      'readPixels',
      () => snapshot.readPixels(0, 0, info) as Uint8Array | null,
    );
    snapshot.dispose();
    return pixels ? { pixels, width: dstW, height: dstH } : null;
  } finally {
    surface.dispose();
  }
}

/**
 * Decodes an image (local file URI) and runs dHash/blur/luminance analysis.
 * Tries two separate decode paths so unusual PNGs, HEIC edge-cases, and
 * files that Skia's URI loader fumbles still have a chance to be hashed.
 *
 * Pixels are always read back downscaled (see MAX_ANALYSIS_EDGE) so a huge
 * source image costs the same as a small one from here on.
 */
export async function decodeAndAnalyze(uri: string): Promise<DecodedImageAnalysis | null> {
  try {
    const image = await profiler.time('skiaDecode', () => loadSkiaImage(uri));
    if (!image) {
      console.warn(`[hashing] could not decode ${uri} (both load paths failed)`);
      return null;
    }

    const srcW = image.width();
    const srcH = image.height();
    if (srcW === 0 || srcH === 0) {
      console.warn(`[hashing] decoded image has zero dimensions for ${uri}`);
      image.dispose();
      return null;
    }

    let readback: ReadbackResult | null;
    try {
      readback = readPixelsBounded(image);
    } finally {
      image.dispose();
    }

    if (!readback) {
      console.warn(`[hashing] pixel readback failed for ${uri} (${srcW}x${srcH})`);
      return null;
    }

    const { pixels, width, height } = readback;
    if (pixels.length < width * height * 4) {
      console.warn(
        `[hashing] readPixels short buffer for ${uri}: got ${pixels.length}, expected ${width * height * 4}`,
      );
      return null;
    }

    const gray = profiler.timeSync('toGrayscale', () => toGrayscale(pixels, width, height));
    const analysis = analyzeGrayscaleImage(gray, width, height, {
      onStage: (stage, ms) => profiler.add(stage, ms),
    });

    // Report the *source* dimensions — callers use these for "which copy is
    // higher resolution", which must reflect the real file, not our
    // downscaled analysis buffer.
    return { ...analysis, width: srcW, height: srcH };
  } catch (err) {
    console.error(`[hashing] decodeAndAnalyze threw for ${uri}:`, err);
    return null;
  }
}
