import type { MediaInfo } from '../../models/MediaInfo';
import { isBlurry } from '../../models/MediaInfo';
import type { DuplicateGroup } from '../grouping';
import { splitHash, hammingDistance32 } from '../hashMath';
import {
  AI_NEAR_MISS_MIN,
  AI_NEAR_MISS_MAX,
  MAX_AI_CANDIDATES_PER_SCAN,
} from './aiConfig';

/**
 * Chooses which assets are worth running the model on.
 *
 * Running inference over an entire library is the obvious approach and the
 * wrong one: at ~4ms/image that is ~35s of pure inference for 9,000 assets
 * on desktop-class hardware and far more on a phone, to answer a question
 * that cheap signals have already settled for most of them. Assets that
 * dHash confidently grouped need no help, and assets nothing resembles need
 * no help either.
 *
 * The model is spent only where cheap signals are genuinely uncertain.
 */

export type CandidateReason =
  /** In a dHash duplicate group — embeddings can confirm or split it. */
  | 'AI_SIMILAR_GROUP'
  /** Just outside the dHash threshold: the band where crops, rotations and
   * re-encodes land, and exactly where dHash is least reliable. */
  | 'AI_NEAR_MISS'
  /** Screenshot-shaped: often near-identical UI that dHash over-merges. */
  | 'AI_SCREENSHOT'
  /** Failed a quality heuristic; ranking benefits from content similarity. */
  | 'AI_LOW_QUALITY';

export interface AiCandidate {
  media: MediaInfo;
  reason: CandidateReason;
}

/**
 * Screenshot detection by geometry, no model required.
 *
 * A screenshot matches the screen's aspect ratio almost exactly. This is a
 * heuristic and named as one — a photo shot in portrait can coincidentally
 * match — which is why it only ever selects an asset for *review*, never for
 * deletion.
 */
export function looksLikeScreenshot(m: MediaInfo, screenAspect: number): boolean {
  if (m.type !== 'image' || m.width === 0 || m.height === 0) return false;
  const aspect = m.width / m.height;
  const inverse = m.height / m.width;
  const tolerance = 0.02;
  const matches =
    Math.abs(aspect - screenAspect) < tolerance || Math.abs(inverse - screenAspect) < tolerance;
  if (!matches) return false;
  // Filenames are a strong corroborating signal when present, but must not
  // be required: screenshots copied or renamed still look like screenshots.
  return true;
}

export function filenameSuggestsScreenshot(m: MediaInfo): boolean {
  const path = m.filePath?.toLowerCase() ?? '';
  return path.includes('screenshot') || path.includes('/screenshots/');
}

export interface SelectionResult {
  candidates: AiCandidate[];
  /** How many were considered before the cap was applied — surfaced so the
   * UI can be honest that a cap was hit rather than implying full coverage. */
  consideredCount: number;
  cappedAt: number | null;
}

/**
 * Builds the candidate set, most-valuable first.
 *
 * Ordering matters because the set is capped: if the cap truncates, it must
 * drop the least useful candidates, not an arbitrary tail.
 */
export function selectAiCandidates(
  media: MediaInfo[],
  groups: DuplicateGroup[],
  screenAspect: number,
  maxCandidates = MAX_AI_CANDIDATES_PER_SCAN,
): SelectionResult {
  const chosen = new Map<string, CandidateReason>();

  // 1. Members of existing duplicate groups — highest value: this is where a
  //    wrong merge is most visible to the user.
  for (const g of groups) {
    for (const p of g.photos) {
      if (p.type === 'image') chosen.set(p.id, 'AI_SIMILAR_GROUP');
    }
  }

  // 2. Near-miss pairs: hashed images that ALMOST matched something.
  const images = media.filter((m) => m.type === 'image' && m.dHash != null);
  const n = images.length;
  if (n > 1) {
    const hi = new Int32Array(n);
    const lo = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const s = splitHash(images[i].dHash as bigint);
      hi[i] = s.hi;
      lo[i] = s.lo;
    }
    // O(n^2) over hashed images only, using the same cheap popcount path as
    // grouping. At ~7,300 images this is the same ~27M comparisons grouping
    // already performs, and it reuses that measured-fast primitive.
    for (let i = 0; i < n; i++) {
      if (chosen.has(images[i].id)) continue;
      for (let j = i + 1; j < n; j++) {
        const d = hammingDistance32(hi[i], lo[i], hi[j], lo[j]);
        if (d >= AI_NEAR_MISS_MIN && d <= AI_NEAR_MISS_MAX) {
          if (!chosen.has(images[i].id)) chosen.set(images[i].id, 'AI_NEAR_MISS');
          if (!chosen.has(images[j].id)) chosen.set(images[j].id, 'AI_NEAR_MISS');
          break; // one near-miss partner is enough to qualify
        }
      }
    }
  }

  // 3. Screenshots — dense near-identical UI that dHash tends to over-merge.
  for (const m of media) {
    if (chosen.has(m.id)) continue;
    if (looksLikeScreenshot(m, screenAspect) || filenameSuggestsScreenshot(m)) {
      chosen.set(m.id, 'AI_SCREENSHOT');
    }
  }

  // 4. Low-quality items, last: useful for ranking but rarely decisive.
  for (const m of media) {
    if (chosen.has(m.id)) continue;
    if (m.type === 'image' && isBlurry(m)) chosen.set(m.id, 'AI_LOW_QUALITY');
  }

  const byId = new Map(media.map((m) => [m.id, m]));
  const priority: CandidateReason[] = [
    'AI_SIMILAR_GROUP',
    'AI_NEAR_MISS',
    'AI_SCREENSHOT',
    'AI_LOW_QUALITY',
  ];

  const ordered: AiCandidate[] = [];
  for (const reason of priority) {
    for (const [id, r] of chosen) {
      if (r !== reason) continue;
      const m = byId.get(id);
      if (m?.filePath) ordered.push({ media: m, reason });
    }
  }

  const considered = ordered.length;
  const capped = considered > maxCandidates;
  return {
    candidates: capped ? ordered.slice(0, maxCandidates) : ordered,
    consideredCount: considered,
    cappedAt: capped ? maxCandidates : null,
  };
}
