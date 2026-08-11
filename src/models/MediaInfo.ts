export type MediaType = 'image' | 'video';

export interface MediaInfo {
  /** expo-media-library asset id, or file URI for folder-scanned items. */
  id: string;

  /** Real file path/URI when available. */
  filePath: string | null;

  type: MediaType;
  fileSizeBytes: number;
  modified: Date;
  width: number;
  height: number;
  durationSeconds: number;

  /**
   * Perceptual hash: for images, of the resized thumbnail; for videos, of
   * an extracted keyframe. Null if hashing failed. Stored as bigint, not
   * number: it's a full 64-bit value and JS `number` only preserves integer
   * precision up to 2^53, which would silently corrupt comparisons whenever
   * a high bit is set.
   */
  dHash: bigint | null;
  blurScore: number | null;
  meanLuminance: number | null;
}

export function isBlurry(m: MediaInfo): boolean {
  return m.blurScore != null && m.blurScore < 60;
}

export function isTooDark(m: MediaInfo): boolean {
  return m.meanLuminance != null && m.meanLuminance < 25;
}

export function isTooBright(m: MediaInfo): boolean {
  return m.meanLuminance != null && m.meanLuminance > 235;
}
