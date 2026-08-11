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

  filesDeleted = 0;
  bytesReclaimed = 0;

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
    this.filesDeleted = 0;
    this.bytesReclaimed = 0;
    this.freeBytesBeforeScan = null;
    this.freeBytesAfterCleanup = null;
  }
}
