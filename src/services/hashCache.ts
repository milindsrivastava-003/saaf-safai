import * as SQLite from 'expo-sqlite';
import type { MediaInfo, MediaType } from '../models/MediaInfo';

/**
 * Persists computed hash/blur/luminance per asset (keyed by id + exact
 * modified timestamp) so a rescan can skip re-decoding anything that
 * hasn't changed since last time — the single biggest lever for "indexing
 * is slow" once a library has already been scanned once.
 *
 * Failures are cached too. That is not an optimisation detail, it is the
 * difference between a warm scan being fast and a warm scan being almost as
 * slow as a cold one: the assets that fail to hash are precisely the
 * expensive ones (huge images, unusual PNGs that fall back to a slower
 * decode, videos whose keyframe extraction stalls until it is killed by the
 * per-asset timeout). Only caching successes meant every rescan paid the
 * full cost of every failure again, forever. A cached failure is still
 * invalidated by the file changing, because the modified time is part of
 * the key — so a genuinely fixed file is retried, but a permanently
 * undecodable one is skipped in microseconds instead of seconds.
 */

const SCHEMA_VERSION = 2;

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync('space_cleaner_cache.db').then(async (db) => {
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS media_cache (
          id TEXT PRIMARY KEY,
          modified INTEGER NOT NULL,
          type TEXT NOT NULL,
          fileSizeBytes INTEGER NOT NULL,
          width INTEGER NOT NULL,
          height INTEGER NOT NULL,
          durationSeconds INTEGER NOT NULL,
          dHash TEXT,
          blurScore REAL,
          meanLuminance REAL,
          failed INTEGER NOT NULL DEFAULT 0,
          failReason TEXT
        );
      `);

      // --- migration to v2: failure caching ---
      // Fresh installs get the columns from the CREATE above and skip this.
      // Existing installs have a v1 table with no `failed` column; adding it
      // via ALTER (rather than dropping and recreating) keeps every already
      // computed hash, so upgrading does not force a fresh cold scan.
      const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(media_cache)');
      const names = new Set(columns.map((c) => c.name));
      if (!names.has('failed')) {
        await db.execAsync('ALTER TABLE media_cache ADD COLUMN failed INTEGER NOT NULL DEFAULT 0');
      }
      if (!names.has('failReason')) {
        await db.execAsync('ALTER TABLE media_cache ADD COLUMN failReason TEXT');
      }
      await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);

      return db;
    });
  }
  return dbPromise;
}

interface CacheRow {
  id: string;
  modified: number;
  type: string;
  fileSizeBytes: number;
  width: number;
  height: number;
  durationSeconds: number;
  dHash: string | null;
  blurScore: number | null;
  meanLuminance: number | null;
  failed: number | null;
  failReason: string | null;
}

/** A cache hit. `failed` distinguishes "we computed this successfully" from
 * "we tried this before and it could not be hashed" — both are hits, and
 * both let the scan skip the expensive work, but they are reported
 * differently in the scan summary. */
export interface CacheEntry {
  info: MediaInfo;
  failed: boolean;
  failReason: string | null;
}

function rowToMediaInfo(row: CacheRow, filePath: string | null): MediaInfo {
  return {
    id: row.id,
    filePath,
    type: row.type as MediaType,
    fileSizeBytes: row.fileSizeBytes,
    modified: new Date(row.modified),
    width: row.width,
    height: row.height,
    durationSeconds: row.durationSeconds,
    dHash: row.dHash != null ? BigInt(row.dHash) : null,
    blurScore: row.blurScore,
    meanLuminance: row.meanLuminance,
  };
}

/**
 * In-memory mirror of the cache table, populated by `preloadCache()`.
 *
 * Profiling a warm scan showed per-row `SELECT`s were the single largest
 * consumer of the worker pool — 45% of total worker time, ~2.6ms each
 * across 8,726 assets, which is bridge/round-trip overhead rather than
 * anything SQLite is slow at (`id` is the primary key). One bulk read
 * replaces all of them: the same rows arrive in a single round trip and
 * every subsequent lookup is a Map hit.
 *
 * Null when not preloaded, which keeps `getCached` correct for callers that
 * do a one-off lookup (adding a single new asset) rather than a full scan.
 */
let preloaded: Map<string, CacheRow> | null = null;

/**
 * Loads the whole cache table into memory for the duration of a scan.
 * Returns the number of rows loaded.
 *
 * Memory is modest and bounded by library size — the rows are small
 * (a few numbers plus a hash string), so even a 100k-asset library is a
 * handful of MB, far less than the pixel buffers the scan handles anyway.
 */
export async function preloadCache(): Promise<number> {
  try {
    const db = await getDb();
    const rows = await db.getAllAsync<CacheRow>('SELECT * FROM media_cache');
    const map = new Map<string, CacheRow>();
    for (const row of rows) map.set(row.id, row);
    preloaded = map;
    return map.size;
  } catch (err) {
    // Non-fatal: fall back to per-row lookups rather than failing the scan.
    console.warn('[hashCache] preloadCache failed, falling back to per-row lookups:', err);
    preloaded = null;
    return 0;
  }
}

/** Drops the in-memory mirror once a scan is done, so it can't go stale and
 * doesn't hold memory for the rest of the session. */
export function releaseCache(): void {
  preloaded = null;
}

function entryFrom(row: CacheRow, modifiedMs: number, filePath: string | null): CacheEntry | null {
  // The modified time is part of the cache key: a row whose timestamp no
  // longer matches describes a version of the file that no longer exists.
  if (row.modified !== modifiedMs) return null;
  return {
    info: rowToMediaInfo(row, filePath),
    failed: (row.failed ?? 0) === 1,
    failReason: row.failReason ?? null,
  };
}

/**
 * Returns a cached entry only if `modifiedMs` matches exactly what was
 * cached — any edit/replace of the file changes its modified time and
 * invalidates the cache automatically. `filePath` is supplied fresh each
 * call (not cached) since content URIs aren't guaranteed stable to persist.
 */
export async function getCached(
  id: string,
  modifiedMs: number,
  filePath: string | null,
): Promise<CacheEntry | null> {
  if (preloaded) {
    const row = preloaded.get(id);
    return row ? entryFrom(row, modifiedMs, filePath) : null;
  }

  try {
    const db = await getDb();
    const row = await db.getFirstAsync<CacheRow>(
      'SELECT * FROM media_cache WHERE id = ? AND modified = ?',
      [id, modifiedMs],
    );
    if (!row) return null;
    return {
      info: rowToMediaInfo(row, filePath),
      failed: (row.failed ?? 0) === 1,
      failReason: row.failReason ?? null,
    };
  } catch (err) {
    console.warn('[hashCache] getCached failed, treating as miss:', err);
    return null;
  }
}

export interface CacheWrite {
  info: MediaInfo;
  failed?: boolean;
  failReason?: string | null;
}

const INSERT_SQL = `INSERT OR REPLACE INTO media_cache
  (id, modified, type, fileSizeBytes, width, height, durationSeconds, dHash, blurScore, meanLuminance, failed, failReason)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function paramsFor(entry: CacheWrite): SQLite.SQLiteBindValue[] {
  const { info } = entry;
  return [
    info.id,
    info.modified.getTime(),
    info.type,
    info.fileSizeBytes,
    info.width,
    info.height,
    info.durationSeconds,
    info.dHash != null ? info.dHash.toString() : null,
    info.blurScore,
    info.meanLuminance,
    entry.failed ? 1 : 0,
    entry.failReason ?? null,
  ];
}

export async function putCached(info: MediaInfo, failed = false, failReason: string | null = null): Promise<void> {
  return putCachedBatch([{ info, failed, failReason }]);
}

/**
 * Writes many entries in ONE transaction.
 *
 * Each `runAsync` outside a transaction is its own implicit transaction,
 * which in WAL mode still means a commit (and the associated fsync) per
 * row. Doing that once per asset meant thousands of commits per scan, on
 * the same thread the scan is trying to make progress on. Batching amortises
 * the commit across the batch; the statement is also prepared once and
 * reused rather than re-parsed per row.
 *
 * Failures here stay non-fatal: a cache write that doesn't land only costs
 * a re-hash on the next scan, which must never be a reason to fail a scan
 * that has already done the expensive work.
 */
export async function putCachedBatch(entries: CacheWrite[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      const stmt = await db.prepareAsync(INSERT_SQL);
      try {
        for (const entry of entries) {
          await stmt.executeAsync(paramsFor(entry));
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  } catch (err) {
    console.warn(
      `[hashCache] putCachedBatch of ${entries.length} failed (non-fatal, will just re-hash next scan):`,
      err,
    );
  }
}

/** Called after a confirmed delete so the cache doesn't grow unboundedly
 * with entries for files that no longer exist. */
export async function removeCached(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = await getDb();
    // Chunked to stay under SQLite's variable limit (default 999) — a bulk
    // delete of a large trash selection would otherwise fail outright.
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const slice = ids.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      await db.runAsync(`DELETE FROM media_cache WHERE id IN (${placeholders})`, slice);
    }
  } catch (err) {
    console.warn('[hashCache] removeCached failed (non-fatal):', err);
  }
}
