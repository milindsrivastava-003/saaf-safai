/**
 * Per-stage timing for the indexing pipeline.
 *
 * The scan is a chain of native calls (thumbnail generation, Skia decode,
 * pixel readback, SQLite) with JS pixel math in between, run across a
 * worker pool. Before this existed the only numbers available were
 * "discovery took X, indexing took Y" — which is enough to see that
 * indexing is slow but not enough to know *which* call is slow, so tuning
 * was guesswork. Every stage below is measured on the real device so the
 * bottleneck is identified rather than assumed.
 *
 * Deliberately a module-level singleton: the timers are called from deep
 * inside the worker pool and threading a context object through every
 * function would add noise to the very code being measured. There is only
 * ever one scan in flight, so a singleton is accurate.
 *
 * Overhead is one Date.now() pair and one Map lookup per stage — negligible
 * next to the millisecond-to-second native calls being measured, and it
 * only accumulates numbers rather than allocating per-sample records.
 */

export interface StageStat {
  /** Wall-clock ms summed across all workers. With concurrency N this can
   * exceed the scan's real duration — that is the point: comparing a
   * stage's summed time against `total worker time` is what reveals how
   * much of the pool each stage actually consumes. */
  totalMs: number;
  count: number;
}

export type StageName =
  | 'discovery'
  | 'cachePreload'
  | 'cacheRead'
  | 'pathResolve'
  | 'stat'
  | 'thumbnailImage'
  | 'thumbnailVideo'
  | 'skiaDecode'
  | 'readPixels'
  | 'downscale'
  | 'toGrayscale'
  | 'dHash'
  | 'blur'
  | 'luminance'
  | 'cacheWrite'
  | 'grouping'
  // AI stages are named separately and never folded into the indexing
  // totals: the whole point of the comparison is BASELINE vs BASELINE+AI,
  // and mixing them would hide what the AI layer actually costs.
  | 'aiModelLoad'
  | 'aiPreprocess'
  | 'aiInference'
  | 'aiCacheRead'
  | 'aiCacheWrite'
  | 'aiGrouping';

class ScanProfiler {
  private stages = new Map<StageName, StageStat>();
  private scanStartMs = 0;
  private scanEndMs = 0;
  private concurrency = 1;

  beginScan(concurrency: number): void {
    this.stages.clear();
    this.scanStartMs = Date.now();
    this.scanEndMs = 0;
    this.concurrency = concurrency;
  }

  endScan(): void {
    this.scanEndMs = Date.now();
  }

  /** Records an already-measured duration. Use when the caller already has
   * start/end timestamps and wrapping in a closure would be awkward. */
  add(stage: StageName, ms: number): void {
    const existing = this.stages.get(stage);
    if (existing) {
      existing.totalMs += ms;
      existing.count++;
    } else {
      this.stages.set(stage, { totalMs: ms, count: 1 });
    }
  }

  /** Times an async stage. Records the duration even when the operation
   * throws — a stage that fails after 15s still consumed 15s of the pool,
   * and hiding that would misattribute the cost. */
  async time<T>(stage: StageName, fn: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      this.add(stage, Date.now() - t0);
    }
  }

  /** Times a synchronous stage (the JS pixel math). */
  timeSync<T>(stage: StageName, fn: () => T): T {
    const t0 = Date.now();
    try {
      return fn();
    } finally {
      this.add(stage, Date.now() - t0);
    }
  }

  get(stage: StageName): StageStat | undefined {
    return this.stages.get(stage);
  }

  snapshot(): Record<string, StageStat> {
    const out: Record<string, StageStat> = {};
    for (const [k, v] of this.stages) out[k] = { ...v };
    return out;
  }

  /** Total wall-clock of the scan, and the pool's theoretical capacity
   * (wall-clock x concurrency) which stage times are measured against. */
  get wallClockMs(): number {
    return (this.scanEndMs || Date.now()) - this.scanStartMs;
  }

  get workerCapacityMs(): number {
    return this.wallClockMs * this.concurrency;
  }

  /**
   * Human-readable breakdown, sorted by cost. Percentages are of total
   * worker capacity (not wall clock), so they answer "how much of the pool
   * did this stage occupy" — the number that actually identifies a
   * bottleneck in a concurrent pipeline.
   */
  report(): string {
    const capacity = this.workerCapacityMs || 1;
    const rows = [...this.stages.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs);

    const lines = rows.map(([name, s]) => {
      const avg = s.count === 0 ? 0 : s.totalMs / s.count;
      const pct = (s.totalMs / capacity) * 100;
      const throughput = s.totalMs === 0 ? 0 : (s.count / s.totalMs) * 1000;
      return (
        `  ${name.padEnd(15)} ${(s.totalMs / 1000).toFixed(1).padStart(8)}s  ` +
        `${pct.toFixed(1).padStart(5)}%  n=${String(s.count).padStart(6)}  ` +
        `avg=${avg.toFixed(1).padStart(7)}ms  ${throughput.toFixed(1).padStart(7)}/s`
      );
    });

    const accounted = rows.reduce((sum, [, s]) => sum + s.totalMs, 0);
    return [
      `[profiler] wall=${(this.wallClockMs / 1000).toFixed(1)}s ` +
        `concurrency=${this.concurrency} ` +
        `capacity=${(capacity / 1000).toFixed(1)}s worker-seconds`,
      `  ${'stage'.padEnd(15)} ${'total'.padStart(9)}  ${'%pool'.padStart(5)}  ${'count'.padStart(8)}  ${'avg'.padStart(11)}  ${'rate'.padStart(8)}`,
      ...lines,
      `  ${'ACCOUNTED'.padEnd(15)} ${(accounted / 1000).toFixed(1).padStart(8)}s  ` +
        `${((accounted / capacity) * 100).toFixed(1).padStart(5)}%  ` +
        `(remainder = pool idle + untimed glue)`,
    ].join('\n');
  }
}

export const profiler = new ScanProfiler();
