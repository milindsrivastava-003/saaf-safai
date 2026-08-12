/**
 * Every tunable for the on-device AI layer.
 *
 * Centralised because these numbers encode measured trade-offs, not taste,
 * and scattering them through the code would make them impossible to
 * re-tune when device benchmarks come back.
 */

/** Bump when the model or the embedding definition changes. It is part of
 * the cache key, so bumping it transparently invalidates every stored
 * embedding rather than silently comparing vectors from different models —
 * which would produce confident nonsense. */
export const MODEL_VERSION = 'mnv3s-embed-1024-v1';

export type ModelVariant = 'fp32' | 'int8';

/**
 * Which model to load.
 *
 * Measured on desktop x86 (1 thread): fp32 3.8ms/img, int8 14.8ms/img — the
 * INT8 build was 4x SLOWER, because dynamic quantization wraps depthwise
 * convolutions in quantize/dequantize work that x86 without VNNI cannot
 * absorb. ARM with dotprod/i8mm may well reverse that, so both models ship
 * and `runModelBenchmark()` decides on the real device instead of trusting
 * either number.
 *
 * fp32 is the default because it is the variant that measured better on the
 * only hardware available at build time, and it also separated
 * same-vs-different photos ~3x more cleanly than INT8.
 */
export const DEFAULT_MODEL_VARIANT: ModelVariant = 'fp32';

/** Model input geometry. Fixed by the exported graph — see assets/models. */
export const MODEL_INPUT_SIZE = 224;
export const EMBEDDING_DIM = 1024;

/** ImageNet normalisation the model was trained with. Applied per channel
 * after scaling pixels to 0..1. Getting these wrong does not error — it
 * just silently produces meaningless embeddings. */
export const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
export const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

/**
 * Cosine similarity required to merge two existing dHash groups.
 *
 * Deliberately high. Measured separation between "same photo, altered" and
 * "different photos" has overlapping tails (worst same-photo pair 0.83 vs
 * best different-photo pair 0.88 on fp32), so no threshold is clean. At
 * 0.95 we accept missing some true merges in exchange for very few false
 * ones — a wrong merge puts unrelated photos in front of the user as
 * "duplicates", which is far more damaging than a missed grouping.
 */
export const AI_MERGE_THRESHOLD = 0.95;

/** Similarity below which two items are treated as unrelated for ranking.
 * Only affects review ordering, never grouping, so it can be looser. */
export const AI_RANK_THRESHOLD = 0.88;

/**
 * dHash Hamming range that makes an asset an AI candidate.
 *
 * Pairs at or under DUPLICATE_HAMMING_THRESHOLD are already grouped and
 * need no help. Pairs far beyond it are genuinely different. The band just
 * outside the threshold is where dHash is least certain — crops, rotations
 * and re-encodes land here — so that is where an embedding adds the most.
 */
export const AI_NEAR_MISS_MIN = 9;
export const AI_NEAR_MISS_MAX = 16;

/** Hard cap on inferences per scan. Prevents a pathological library from
 * turning the enhancement pass into an hours-long background job. */
export const MAX_AI_CANDIDATES_PER_SCAN = 1500;

/** Below this many candidates the pass is skipped: spinning up a model to
 * process a handful of images costs more than it returns. */
export const MIN_AI_CANDIDATES = 12;

/**
 * Concurrent inference workers.
 *
 * 1 by default and not raised without measurement. ONNX Runtime already
 * uses intra-op threads internally, so JS-level concurrency mostly adds
 * memory pressure and contention rather than throughput — and this runs on
 * phones that are simultaneously decoding images.
 */
export const AI_CONCURRENCY_LOW_END = 1;
export const AI_CONCURRENCY_DEFAULT = 1;

/** Assets processed between yields to the JS thread, so the UI stays
 * responsive while the enhancement pass runs in the background. */
export const AI_BATCH_SIZE = 8;

/** Per-image inference budget. Anything slower is treated as a failure and
 * skipped, so one pathological asset cannot stall the queue. */
export const AI_INFERENCE_TIMEOUT_MS = 8000;

/** Model load budget. Exceeding it disables AI for the session rather than
 * leaving the user waiting on an enhancement that may never arrive. */
export const AI_MODEL_LOAD_TIMEOUT_MS = 20000;
