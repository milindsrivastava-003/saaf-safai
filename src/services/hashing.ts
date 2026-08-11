import { Skia, ColorType, AlphaType } from '@shopify/react-native-skia';
import * as FileSystem from 'expo-file-system/legacy';
import { analyzeGrayscaleImage, toGrayscale, type ImageAnalysis } from './hashMath';

export type { ImageAnalysis } from './hashMath';
export { hammingDistance } from './hashMath';

export interface DecodedImageAnalysis extends ImageAnalysis {
  width: number;
  height: number;
}

/**
 * Tries every available method to get a Skia image object from a URI:
 * 1. Skia.Data.fromURI  (fast path — direct file load)
 * 2. FileSystem base64  (fallback — some PNGs/unusual formats that Skia's URI
 *    loader rejects can still be decoded when fed as raw bytes)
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

  // --- path 2: raw bytes via FileSystem ---
  try {
    const filePath = uri.startsWith('file://') ? uri.slice(7) : uri;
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

/**
 * Decodes an image (local file URI) and runs dHash/blur/luminance analysis.
 * Tries two separate decode paths so unusual PNGs, HEIC edge-cases, and
 * files that Skia's URI loader fumbles still have a chance to be hashed.
 */
export async function decodeAndAnalyze(uri: string): Promise<DecodedImageAnalysis | null> {
  try {
    const image = await loadSkiaImage(uri);
    if (!image) {
      console.warn(`[hashing] could not decode ${uri} (both load paths failed)`);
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
        `[hashing] readPixels short buffer for ${uri}: got ${pixels.length}, expected ${width * height * 4}`,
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
