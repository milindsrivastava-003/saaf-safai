import { Skia, ColorType, AlphaType } from '@shopify/react-native-skia';
import { analyzeGrayscaleImage, toGrayscale, type ImageAnalysis } from './hashMath';

export type { ImageAnalysis } from './hashMath';
export { hammingDistance } from './hashMath';

export interface DecodedImageAnalysis extends ImageAnalysis {
  width: number;
  height: number;
}

/**
 * Decodes an image (local file URI) and runs the same dHash/blur/luminance
 * analysis as the Flutter version. This is the one piece of the hashing
 * pipeline that genuinely needs native code (Skia) and therefore can't run
 * in plain Jest — the actual math it delegates to (hashMath.ts) is unit
 * tested directly instead.
 *
 * Note: hash *values* will differ from the old Flutter build's (different
 * underlying JPEG/PNG decoder), but duplicate-detection *behavior* is the
 * same algorithm: identical images -> identical hash, near-duplicates ->
 * low Hamming distance.
 *
 * Every failure path logs *why* it failed (console.warn/error) — these
 * show up in the Metro terminal / `adb logcat`, not in the app UI itself.
 * If dHash silently ends up null for every photo, duplicate grouping will
 * find nothing, which looks like "matching isn't working" with no visible
 * cause unless these logs are checked.
 */
export async function decodeAndAnalyze(uri: string): Promise<DecodedImageAnalysis | null> {
  try {
    const data = await Skia.Data.fromURI(uri);
    if (!data) {
      console.warn(`[hashing] Skia.Data.fromURI returned null for ${uri}`);
      return null;
    }

    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) {
      console.warn(`[hashing] MakeImageFromEncoded failed to decode ${uri}`);
      return null;
    }

    const width = image.width();
    const height = image.height();
    if (width === 0 || height === 0) {
      console.warn(`[hashing] decoded image has zero dimensions for ${uri}`);
      image.dispose();
      return null;
    }

    const pixels = image.readPixels(0, 0, {
      width,
      height,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    }) as Uint8Array | null;
    image.dispose();

    if (!pixels) {
      console.warn(`[hashing] readPixels returned null for ${uri} (${width}x${height})`);
      return null;
    }
    if (pixels.length < width * height * 4) {
      console.warn(
        `[hashing] readPixels returned a short buffer for ${uri}: got ${pixels.length}, expected ${width * height * 4}`,
      );
      return null;
    }

    const gray = toGrayscale(pixels, width, height);
    const analysis = analyzeGrayscaleImage(gray, width, height);
    return { ...analysis, width, height };
  } catch (err) {
    console.error(`[hashing] decodeAndAnalyze threw for ${uri}:`, err);
    return null;
  }
}
