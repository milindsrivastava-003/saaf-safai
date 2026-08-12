import type { MediaInfo } from '../../models/MediaInfo';
import { DuplicateGroup } from '../grouping';
import { profiler } from '../scanProfiler';
import {
  ensureModelLoaded,
  isAiAvailable,
  embedImage,
  cosineSimilarity,
  getAiUnavailableReason,
} from './embeddingEngine';
import { preloadEmbeddings, putEmbeddings, type EmbeddingWrite } from './embeddingCache';
import { selectAiCandidates, type AiCandidate, type CandidateReason } from './candidateSelection';
import {
  AI_MERGE_THRESHOLD,
  AI_BATCH_SIZE,
  AI_CONCURRENCY_DEFAULT,
  MIN_AI_CANDIDATES,
  DEFAULT_MODEL_VARIANT,
  type ModelVariant,
} from './aiConfig';

/**
 * The AI enhancement pass.
 *
 * Runs strictly AFTER a scan has completed and results are already on
 * screen. It refines grouping; it never gates it. If the model is missing,
 * the runtime is broken, or every inference fails, the user still has a
 * complete, usable scan — they simply do not get the extra grouping.
 *
 * Nothing here deletes anything. It produces suggested merges and a ranking;
 * every deletion still goes through review, trash and explicit confirmation.
 */

export interface AiOutcome {
  status: 'skipped' | 'unavailable' | 'completed' | 'cancelled';
  reason?: string;
  candidatesConsidered: number;
  candidatesProcessed: number;
  cacheHits: number;
  inferenceCount: number;
  failures: number;
  mergesApplied: number;
  groupsAfter: number;
  durationMs: number;
  cappedAt: number | null;
}

const EMPTY_OUTCOME: AiOutcome = {
  status: 'skipped',
  candidatesConsidered: 0,
  candidatesProcessed: 0,
  cacheHits: 0,
  inferenceCount: 0,
  failures: 0,
  mergesApplied: 0,
  groupsAfter: 0,
  durationMs: 0,
  cappedAt: null,
};

export interface AiProgress {
  done: number;
  total: number;
}

export interface RunAiOptions {
  media: MediaInfo[];
  groups: DuplicateGroup[];
  screenAspect: number;
  variant?: ModelVariant;
  concurrency?: number;
  signal?: { cancelled: boolean };
  onProgress?: (p: AiProgress) => void;
}

export interface AiResult {
  outcome: AiOutcome;
  /** Regrouped duplicates. Identical to the input groups when nothing merged,
   * so callers can always assign this safely. */
  groups: DuplicateGroup[];
  /** Per-asset reason, for explaining recommendations in the UI. */
  reasons: Map<string, CandidateReason>;
}

export async function runAiEnhancement(opts: RunAiOptions): Promise<AiResult> {
  const {
    media,
    groups,
    screenAspect,
    variant = DEFAULT_MODEL_VARIANT,
    concurrency = AI_CONCURRENCY_DEFAULT,
    signal,
    onProgress,
  } = opts;

  const started = Date.now();
  const selection = selectAiCandidates(media, groups, screenAspect);
  const reasons = new Map<string, CandidateReason>(
    selection.candidates.map((c) => [c.media.id, c.reason]),
  );

  if (selection.candidates.length < MIN_AI_CANDIDATES) {
    return {
      outcome: {
        ...EMPTY_OUTCOME,
        status: 'skipped',
        reason: `only ${selection.candidates.length} candidates (min ${MIN_AI_CANDIDATES})`,
        candidatesConsidered: selection.consideredCount,
        durationMs: Date.now() - started,
        groupsAfter: groups.length,
      },
      groups,
      reasons,
    };
  }

  await ensureModelLoaded(variant);
  if (!isAiAvailable()) {
    return {
      outcome: {
        ...EMPTY_OUTCOME,
        status: 'unavailable',
        reason: getAiUnavailableReason() ?? 'model not available',
        candidatesConsidered: selection.consideredCount,
        durationMs: Date.now() - started,
        groupsAfter: groups.length,
      },
      groups,
      reasons,
    };
  }

  const cached = await preloadEmbeddings();
  const vectors = new Map<string, Float32Array>();
  const pendingWrites: EmbeddingWrite[] = [];

  let cacheHits = 0;
  let inferenceCount = 0;
  let failures = 0;
  let done = 0;

  const queue: AiCandidate[] = selection.candidates;
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (signal?.cancelled) return;
      const i = next++;
      if (i >= queue.length) return;

      const { media: m } = queue[i];
      const hit = cached.get(m.id);
      // Modified time is part of the cache identity: a file edited in place
      // keeps its id but is a different image.
      if (hit && hit.modified === m.modified.getTime()) {
        vectors.set(m.id, hit.vec);
        cacheHits++;
      } else if (m.filePath) {
        const vec = await embedImage(m.filePath);
        inferenceCount++;
        if (vec) {
          vectors.set(m.id, vec);
          pendingWrites.push({ assetId: m.id, modified: m.modified.getTime(), vec });
        } else {
          failures++;
        }
      } else {
        failures++;
      }

      done++;
      if (done % AI_BATCH_SIZE === 0) {
        onProgress?.({ done, total: queue.length });
        // Flush incrementally so a scan interrupted midway keeps the work
        // already paid for, and yield so the UI stays responsive.
        if (pendingWrites.length >= AI_BATCH_SIZE * 4) {
          await putEmbeddings(pendingWrites.splice(0, pendingWrites.length));
        }
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, queue.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  await putEmbeddings(pendingWrites);
  onProgress?.({ done, total: queue.length });

  if (signal?.cancelled) {
    return {
      outcome: {
        ...EMPTY_OUTCOME,
        status: 'cancelled',
        candidatesConsidered: selection.consideredCount,
        candidatesProcessed: done,
        cacheHits,
        inferenceCount,
        failures,
        durationMs: Date.now() - started,
        groupsAfter: groups.length,
      },
      groups,
      reasons,
    };
  }

  const mergeStart = Date.now();
  const { groups: merged, mergesApplied } = mergeGroupsByEmbedding(groups, vectors);
  profiler.add('aiGrouping', Date.now() - mergeStart);

  return {
    outcome: {
      status: 'completed',
      candidatesConsidered: selection.consideredCount,
      candidatesProcessed: done,
      cacheHits,
      inferenceCount,
      failures,
      mergesApplied,
      groupsAfter: merged.length,
      durationMs: Date.now() - started,
      cappedAt: selection.cappedAt,
    },
    groups: merged,
    reasons,
  };
}

/**
 * Merges duplicate groups whose contents are visually near-identical.
 *
 * Only ever *merges* existing groups; it never splits one and never creates
 * a group from ungrouped photos. dHash stays authoritative about what is a
 * duplicate, and the embedding is allowed to say only "these two sets are
 * the same scene" — which is the case dHash misses on crops and rotations.
 *
 * The threshold is deliberately high (see AI_MERGE_THRESHOLD): measured
 * same-vs-different distributions overlap at the tails, so a permissive
 * threshold would present unrelated photos to the user as duplicates.
 */
function mergeGroupsByEmbedding(
  groups: DuplicateGroup[],
  vectors: Map<string, Float32Array>,
): { groups: DuplicateGroup[]; mergesApplied: number } {
  if (groups.length < 2) return { groups, mergesApplied: 0 };

  // One representative per group keeps this O(g²) in group count (hundreds)
  // rather than O(n²) in photos (thousands).
  const reps: { index: number; vec: Float32Array }[] = [];
  groups.forEach((g, index) => {
    for (const p of g.photos) {
      const v = vectors.get(p.id);
      if (v) {
        reps.push({ index, vec: v });
        return;
      }
    }
  });

  const parent = new Int32Array(groups.length);
  for (let i = 0; i < groups.length; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };

  let mergesApplied = 0;
  for (let a = 0; a < reps.length; a++) {
    for (let b = a + 1; b < reps.length; b++) {
      if (cosineSimilarity(reps[a].vec, reps[b].vec) < AI_MERGE_THRESHOLD) continue;
      const ra = find(reps[a].index);
      const rb = find(reps[b].index);
      if (ra !== rb) {
        parent[ra] = rb;
        mergesApplied++;
      }
    }
  }

  if (mergesApplied === 0) return { groups, mergesApplied: 0 };

  const buckets = new Map<number, MediaInfo[]>();
  groups.forEach((g, i) => {
    const root = find(i);
    const bucket = buckets.get(root);
    if (bucket) bucket.push(...g.photos);
    else buckets.set(root, [...g.photos]);
  });

  const result = [...buckets.values()].map((photos) => new DuplicateGroup(photos));
  result.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return { groups: result, mergesApplied };
}
