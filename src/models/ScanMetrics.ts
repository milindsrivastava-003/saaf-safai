/**
 * Timing/throughput data for the whole pipeline: discover files -> index
 * (hash/analyze) -> group duplicates -> user reviews -> delete. Durations
 * are stored as milliseconds (numbers), mirroring Dart's Duration approach.
 */
export class ScanMetrics {
  pipelineStartedAt: Date | null = null;
  pipelineFinishedAt: Date | null = null; // set when deletion completes

  discoveryDurationMs = 0;
  indexingDurationMs = 0;
  groupingDurationMs = 0;
  reviewDurationMs = 0;
  deletionDurationMs = 0;

  itemsDiscovered = 0;
  imagesIndexed = 0;
  videosIndexed = 0;
  bytesScanned = 0;

  duplicateGroupsFound = 0;
  duplicateItemsFound = 0;
  blurryItemsFound = 0;

  /** Photos that were listed but couldn't be hashed (decode failure,
   * unreadable file). If this is high, duplicate detection will find
   * little/nothing — check the Metro terminal / `adb logcat` for
   * "[hashing]"/"[galleryScanner]" warnings explaining why. */
  hashFailureCount = 0;

  /** Items reused from the on-disk cache instead of being re-hashed —
   * shown so caching's effect on rescan speed is visible, not just felt. */
  cacheHitCount = 0;

  /**
   * Outcome breakdown. Every discovered item lands in exactly one bucket,
   * so `indexed + skipped + failed === itemsDiscovered` always holds. Kept
   * separate from `hashFailureCount` (which lumps the last two together)
   * because "we deliberately didn't try" and "we tried and it broke" need
   * different responses from both the user and whoever is debugging.
   */
  itemsIndexed = 0;
  itemsSkipped = 0;
  itemsFailed = 0;

  /** Bounded sample of what went wrong, so a bad scan can be diagnosed from
   * the metrics screen rather than requiring a logcat capture. */
  failureSamples: { filename: string; outcome: string; reason: string }[] = [];

  /**
   * Per-stage timing, summed across all workers (see scanProfiler). Because
   * the pipeline runs concurrently these sum to more than the wall clock —
   * comparing a stage against total worker capacity is what identifies the
   * real bottleneck, which plain start/end timings could not do.
   */
  stageTimings: Record<string, { totalMs: number; count: number }> = {};
  /** Wall-clock x concurrency: the pool's total capacity for the scan, and
   * the denominator the stage percentages are computed against. */
  workerCapacityMs = 0;
  concurrency = 0;

  filesDeleted = 0;
  bytesReclaimed = 0;

  /**
   * On-device AI enhancement stats.
   *
   * Kept entirely separate from the indexing numbers above: the comparison
   * that matters is BASELINE vs BASELINE+AI, and folding AI time into
   * `indexingDurationMs` would make both meaningless.
   */
  aiStatus: 'idle' | 'running' | 'completed' | 'unavailable' | 'skipped' | 'cancelled' = 'idle';
  aiUnavailableReason: string | null = null;
  aiModelVariant: string | null = null;
  aiCandidatesConsidered = 0;
  aiCandidatesProcessed = 0;
  aiCacheHits = 0;
  aiInferenceCount = 0;
  aiFailures = 0;
  aiMergesApplied = 0;
  aiDurationMs = 0;
  aiCappedAt: number | null = null;

  /** Candidates per second, counting cache hits — this is the number that
   * shows whether candidate reduction plus caching is actually working. */
  get aiThroughputPerSecond(): number {
    const secs = this.aiDurationMs / 1000;
    return secs === 0 ? 0 : this.aiCandidatesProcessed / secs;
  }

  /** How much of the library the AI pass actually touched. The whole design
   * goal is for this to stay small. */
  get aiCoveragePercent(): number {
    if (this.itemsDiscovered === 0) return 0;
    return (this.aiCandidatesProcessed / this.itemsDiscovered) * 100;
  }

  /** Device-wide free space (not app-internal), captured right before the
   * scan starts and right after a cleanup completes — a real, measured
   * "before vs after" rather than just the sum of deleted file sizes,
   * shown on the Storage screen. Null until a scan/cleanup has run this
   * session. */
  freeBytesBeforeScan: number | null = null;
  freeBytesAfterCleanup: number | null = null;

  /** Discovery + indexing + grouping — the automated detection work, not
   * counting time the human spends swiping through review. */
  get automatedPipelineDurationMs(): number {
    return this.discoveryDurationMs + this.indexingDurationMs + this.groupingDurationMs;
  }

  get endToEndDurationMs(): number {
    return this.automatedPipelineDurationMs + this.reviewDurationMs + this.deletionDurationMs;
  }

  get indexingItemsPerSecond(): number {
    const secs = this.indexingDurationMs / 1000;
    return secs === 0 ? 0 : this.itemsDiscovered / secs;
  }

  get indexingMbPerSecond(): number {
    const secs = this.indexingDurationMs / 1000;
    if (secs === 0) return 0;
    return this.bytesScanned / (1024 * 1024) / secs;
  }

  /** Share of discovered items served from the cache. This is the number
   * that tells you whether a rescan is actually incremental. */
  get cacheHitRatePercent(): number {
    if (this.itemsDiscovered === 0) return 0;
    return (this.cacheHitCount / this.itemsDiscovered) * 100;
  }

  /** Stages sorted most-expensive first, with their share of total worker
   * capacity — i.e. how much of the pool each one occupied. */
  stageBreakdown(): { name: string; totalMs: number; count: number; avgMs: number; pctOfPool: number }[] {
    const capacity = this.workerCapacityMs || 1;
    return Object.entries(this.stageTimings)
      .map(([name, s]) => ({
        name,
        totalMs: s.totalMs,
        count: s.count,
        avgMs: s.count === 0 ? 0 : s.totalMs / s.count,
        pctOfPool: (s.totalMs / capacity) * 100,
      }))
      .sort((a, b) => b.totalMs - a.totalMs);
  }

  get dedupeRatePercent(): number {
    if (this.itemsDiscovered === 0) return 0;
    return (this.duplicateItemsFound / this.itemsDiscovered) * 100;
  }

  reset(): void {
    this.pipelineStartedAt = null;
    this.pipelineFinishedAt = null;
    this.discoveryDurationMs = 0;
    this.indexingDurationMs = 0;
    this.groupingDurationMs = 0;
    this.reviewDurationMs = 0;
    this.deletionDurationMs = 0;
    this.itemsDiscovered = 0;
    this.imagesIndexed = 0;
    this.videosIndexed = 0;
    this.bytesScanned = 0;
    this.duplicateGroupsFound = 0;
    this.duplicateItemsFound = 0;
    this.blurryItemsFound = 0;
    this.hashFailureCount = 0;
    this.cacheHitCount = 0;
    this.itemsIndexed = 0;
    this.itemsSkipped = 0;
    this.itemsFailed = 0;
    this.failureSamples = [];
    this.stageTimings = {};
    this.workerCapacityMs = 0;
    this.concurrency = 0;
    this.aiStatus = 'idle';
    this.aiUnavailableReason = null;
    this.aiModelVariant = null;
    this.aiCandidatesConsidered = 0;
    this.aiCandidatesProcessed = 0;
    this.aiCacheHits = 0;
    this.aiInferenceCount = 0;
    this.aiFailures = 0;
    this.aiMergesApplied = 0;
    this.aiDurationMs = 0;
    this.aiCappedAt = null;
    this.filesDeleted = 0;
    this.bytesReclaimed = 0;
    this.freeBytesBeforeScan = null;
    this.freeBytesAfterCleanup = null;
  }
}
