// NOTE: onnxruntime-react-native is deliberately NOT imported at module
// scope. Its entry point runs `NativeModules.Onnxruntime.install()` as a
// top-level side effect, and under the New Architecture (bridgeless)
// `NativeModules.Onnxruntime` is null — so merely importing it throws
// "Cannot read property 'install' of null" during bundle evaluation and
// takes the entire app down before it renders.
//
// AI is an optional enhancement, so it must not be able to do that. The
// module is required lazily inside a try/catch at first use; if the native
// side is missing, AI reports itself unavailable and everything else runs
// exactly as before.
import type { InferenceSession as OrtInferenceSession, Tensor as OrtTensor } from 'onnxruntime-react-native';
import { Asset } from 'expo-asset';
import { decodeToSquareRgba } from '../hashing';
import { profiler } from '../scanProfiler';
import { withTimeout } from '../../utils/withTimeout';
import {
  MODEL_INPUT_SIZE,
  EMBEDDING_DIM,
  IMAGENET_MEAN,
  IMAGENET_STD,
  DEFAULT_MODEL_VARIANT,
  AI_INFERENCE_TIMEOUT_MS,
  AI_MODEL_LOAD_TIMEOUT_MS,
  type ModelVariant,
} from './aiConfig';

/**
 * On-device MobileNetV3-Small embedding extraction.
 *
 * Everything here is an *enhancement*. The scanner, duplicate grouping,
 * blur/luminance analysis, review and deletion must all keep working if the
 * model never loads — so every entry point resolves to null rather than
 * throwing, and `isAvailable()` lets callers skip the pass entirely.
 *
 * Runs fully offline against a model bundled in the APK. Nothing is
 * uploaded: no images, no embeddings, no paths.
 */

// Metro resolves these to bundled assets (see metro.config.js assetExts).
const MODEL_FILES: Record<ModelVariant, number> = {
  fp32: require('../../../assets/models/mobilenetv3s_embed_fp32.onnx'),
  int8: require('../../../assets/models/mobilenetv3s_embed_int8.onnx'),
};

export type AiStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

/** Minimal shape of the parts of onnxruntime-react-native we use, so the
 * lazy require can be typed without importing the module eagerly. */
interface OrtModule {
  InferenceSession: {
    create(path: string): Promise<OrtInferenceSession>;
  };
  Tensor: new (
    type: 'float32',
    data: Float32Array,
    dims: number[],
  ) => OrtTensor;
}

let ort: OrtModule | null = null;

/**
 * Requires onnxruntime-react-native, returning null if it cannot initialise.
 *
 * The require itself is the dangerous operation (see the note at the top of
 * this file), so it lives behind a try/catch and is attempted only once.
 */
function loadOrtModule(): OrtModule | null {
  if (ort) return ort;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('onnxruntime-react-native') as OrtModule;
    if (!mod?.InferenceSession?.create || !mod?.Tensor) {
      throw new Error('onnxruntime-react-native loaded but has no usable API');
    }
    ort = mod;
    return ort;
  } catch (err) {
    console.warn('[ai] onnxruntime-react-native could not be loaded:', err);
    return null;
  }
}

let session: OrtInferenceSession | null = null;
let status: AiStatus = 'idle';
let loadPromise: Promise<OrtInferenceSession | null> | null = null;
let loadedVariant: ModelVariant | null = null;
let unavailableReason: string | null = null;

export function getAiStatus(): AiStatus {
  return status;
}

export function getAiUnavailableReason(): string | null {
  return unavailableReason;
}

export function getLoadedVariant(): ModelVariant | null {
  return loadedVariant;
}

/**
 * Loads the model once and caches the session.
 *
 * Concurrent callers share a single in-flight load — creating several ORT
 * sessions for the same graph would multiply memory for no benefit. A
 * failure here is recorded and sticky: retrying a broken runtime on every
 * scan would just repeat the cost.
 */
export async function ensureModelLoaded(
  variant: ModelVariant = DEFAULT_MODEL_VARIANT,
): Promise<OrtInferenceSession | null> {
  if (session && loadedVariant === variant) return session;
  if (status === 'unavailable') return null;
  if (loadPromise) return loadPromise;

  status = 'loading';
  loadPromise = (async () => {
    const started = Date.now();
    try {
      const runtime = loadOrtModule();
      if (!runtime) {
        throw new Error(
          'ONNX Runtime native module unavailable (New Architecture interop). AI disabled.',
        );
      }

      const asset = Asset.fromModule(MODEL_FILES[variant]);
      await asset.downloadAsync(); // no-op for bundled assets; materialises localUri
      const uri = asset.localUri ?? asset.uri;
      if (!uri) throw new Error('model asset has no local URI');

      const path = uri.startsWith('file://') ? uri.slice(7) : uri;
      const created = await withTimeout(
        runtime.InferenceSession.create(path),
        AI_MODEL_LOAD_TIMEOUT_MS,
        `InferenceSession.create(${variant})`,
      );

      session = created;
      loadedVariant = variant;
      status = 'ready';
      unavailableReason = null;
      profiler.add('aiModelLoad', Date.now() - started);
      console.log(
        `[ai] loaded ${variant} model in ${Date.now() - started}ms ` +
          `(inputs=${created.inputNames.join(',')} outputs=${created.outputNames.join(',')})`,
      );
      return created;
    } catch (err) {
      // Most likely causes: onnxruntime-react-native not linked into this
      // build, or the New Architecture interop layer refusing the module.
      // Either way AI is simply off for this session.
      status = 'unavailable';
      unavailableReason = err instanceof Error ? err.message : String(err);
      profiler.add('aiModelLoad', Date.now() - started);
      console.warn('[ai] model unavailable, continuing without AI:', err);
      return null;
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

export function isAiAvailable(): boolean {
  return status === 'ready' && session !== null;
}

/**
 * RGBA bytes -> normalised NCHW float tensor.
 *
 * Alpha is dropped rather than composited: the model has no alpha channel,
 * and compositing onto an assumed background colour would alter the pixels
 * of every transparent PNG in a way the model never saw during training.
 */
export function preprocessRgba(rgba: Uint8Array, size = MODEL_INPUT_SIZE): Float32Array {
  const plane = size * size;
  const out = new Float32Array(3 * plane);

  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    // Channel-planar (CHW), not interleaved: that is the layout the graph
    // expects, and building it directly avoids a second transpose pass.
    out[i] = (rgba[p] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
    out[plane + i] = (rgba[p + 1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
    out[2 * plane + i] = (rgba[p + 2] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
  }
  return out;
}

/**
 * Produces one L2-normalised embedding, or null on any failure.
 *
 * Never throws: the caller is a background enhancement loop over thousands
 * of assets, and one unreadable file must not stop the rest.
 */
export async function embedImage(uri: string): Promise<Float32Array | null> {
  const sess = session;
  if (!sess) return null;

  let rgba: Uint8Array | null;
  const preStart = Date.now();
  try {
    rgba = await decodeToSquareRgba(uri, MODEL_INPUT_SIZE);
  } catch (err) {
    console.warn(`[ai] decode failed for ${uri}:`, err);
    return null;
  }
  if (!rgba || rgba.length < MODEL_INPUT_SIZE * MODEL_INPUT_SIZE * 4) {
    profiler.add('aiPreprocess', Date.now() - preStart);
    return null;
  }

  const input = preprocessRgba(rgba, MODEL_INPUT_SIZE);
  profiler.add('aiPreprocess', Date.now() - preStart);

  const infStart = Date.now();
  try {
    const runtime = ort;
    if (!runtime) return null;
    const tensor = new runtime.Tensor('float32', input, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]);
    const feeds: Record<string, OrtTensor> = { [sess.inputNames[0]]: tensor };
    const result = await withTimeout(
      sess.run(feeds),
      AI_INFERENCE_TIMEOUT_MS,
      `inference ${uri}`,
    );

    const out = result[sess.outputNames[0]];
    const data = out?.data as Float32Array | undefined;
    if (!data || data.length !== EMBEDDING_DIM) {
      console.warn(`[ai] unexpected output length ${data?.length} for ${uri}`);
      return null;
    }
    // The graph already L2-normalises, but re-normalising is cheap and makes
    // "cosine == dot product" a guarantee of this function rather than an
    // assumption about a model file that could later be swapped.
    return normalize(new Float32Array(data));
  } catch (err) {
    console.warn(`[ai] inference failed for ${uri}:`, err);
    return null;
  } finally {
    profiler.add('aiInference', Date.now() - infStart);
  }
}

export function normalize(v: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum);
  if (norm > 1e-12) {
    for (let i = 0; i < v.length; i++) v[i] /= norm;
  }
  return v;
}

/** Cosine similarity. Both inputs are expected normalised, so this is a
 * plain dot product — the single hottest operation in AI grouping. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** Releases the session. Called when AI is disabled so a model the user
 * turned off does not keep holding native memory. */
export async function releaseModel(): Promise<void> {
  try {
    await session?.release();
  } catch {
    // Releasing a already-dead session is not worth surfacing.
  }
  session = null;
  loadedVariant = null;
  status = 'idle';
}
