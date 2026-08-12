import type { MediaInfo } from '../../models/MediaInfo';
import {
  ensureModelLoaded,
  embedImage,
  cosineSimilarity,
  releaseModel,
  isAiAvailable,
  getAiUnavailableReason,
} from './embeddingEngine';
import { MODEL_INPUT_SIZE, type ModelVariant } from './aiConfig';

/**
 * Benchmarks both bundled model variants on the actual device.
 *
 * This exists because the fp32-vs-INT8 choice could only be measured on
 * desktop x86 at build time, where INT8 was 4x SLOWER (14.8ms vs 3.8ms) and
 * separated same-from-different photos ~3x worse. ARM CPUs with dotprod/i8mm
 * may invert the speed result entirely, and the honest way to settle it is
 * to run both here rather than pick from a datasheet.
 *
 * Reports throughput AND discrimination, because a faster model that cannot
 * tell two photos apart is worthless for this feature.
 */

export interface VariantBenchmark {
  variant: ModelVariant;
  available: boolean;
  reason?: string;
  loadMs: number;
  imagesRun: number;
  avgInferenceMs: number;
  throughputPerSecond: number;
  /** Mean cosine between distinct photos. Lower is better — it means the
   * model actually distinguishes them. */
  meanDifferentSimilarity: number | null;
  maxDifferentSimilarity: number | null;
}

export interface BenchmarkReport {
  sampleSize: number;
  variants: VariantBenchmark[];
  recommendation: string;
}

/**
 * Runs both variants over a sample of real photos from the user's library.
 *
 * Uses real photos deliberately: synthetic probes gave misleading answers
 * during development (Gaussian noise made every pair look 0.94 similar,
 * which is correct for noise and useless as a signal).
 */
export async function runModelBenchmark(
  media: MediaInfo[],
  sampleSize = 24,
): Promise<BenchmarkReport> {
  const sample = media
    .filter((m) => m.type === 'image' && m.filePath)
    // Spread across the library rather than taking the first N, which would
    // sample one folder/time period and understate real diversity.
    .filter((_, i, arr) => i % Math.max(1, Math.floor(arr.length / sampleSize)) === 0)
    .slice(0, sampleSize);

  const variants: VariantBenchmark[] = [];

  for (const variant of ['fp32', 'int8'] as ModelVariant[]) {
    await releaseModel();

    const loadStart = Date.now();
    await ensureModelLoaded(variant);
    const loadMs = Date.now() - loadStart;

    if (!isAiAvailable()) {
      variants.push({
        variant,
        available: false,
        reason: getAiUnavailableReason() ?? 'unavailable',
        loadMs,
        imagesRun: 0,
        avgInferenceMs: 0,
        throughputPerSecond: 0,
        meanDifferentSimilarity: null,
        maxDifferentSimilarity: null,
      });
      continue;
    }

    const vecs: Float32Array[] = [];
    const runStart = Date.now();
    for (const m of sample) {
      const v = await embedImage(m.filePath as string);
      if (v) vecs.push(v);
    }
    const totalMs = Date.now() - runStart;

    const sims: number[] = [];
    for (let i = 0; i < vecs.length; i++) {
      for (let j = i + 1; j < vecs.length; j++) sims.push(cosineSimilarity(vecs[i], vecs[j]));
    }

    variants.push({
      variant,
      available: true,
      loadMs,
      imagesRun: vecs.length,
      avgInferenceMs: vecs.length === 0 ? 0 : totalMs / vecs.length,
      throughputPerSecond: totalMs === 0 ? 0 : (vecs.length / totalMs) * 1000,
      meanDifferentSimilarity: sims.length ? sims.reduce((a, b) => a + b, 0) / sims.length : null,
      maxDifferentSimilarity: sims.length ? Math.max(...sims) : null,
    });
  }

  await releaseModel();

  const usable = variants.filter((v) => v.available && v.imagesRun > 0);
  let recommendation: string;
  if (usable.length === 0) {
    recommendation = 'Neither variant ran — AI is unavailable on this device.';
  } else {
    // Speed alone is not the criterion. A variant that is faster but whose
    // unrelated-photo similarity is much higher cannot support a threshold.
    const best = usable.reduce((a, b) => {
      const aSep = 1 - (a.meanDifferentSimilarity ?? 1);
      const bSep = 1 - (b.meanDifferentSimilarity ?? 1);
      const aScore = a.throughputPerSecond * Math.max(aSep, 0.01);
      const bScore = b.throughputPerSecond * Math.max(bSep, 0.01);
      return bScore > aScore ? b : a;
    });
    recommendation =
      `Use ${best.variant}: ${best.avgInferenceMs.toFixed(1)}ms/image, ` +
      `mean unrelated similarity ${best.meanDifferentSimilarity?.toFixed(3)}. ` +
      `Set DEFAULT_MODEL_VARIANT in aiConfig.ts accordingly.`;
  }

  const report: BenchmarkReport = { sampleSize: sample.length, variants, recommendation };
  console.log(`[ai:benchmark] input ${MODEL_INPUT_SIZE}px\n${JSON.stringify(report, null, 2)}`);
  return report;
}
