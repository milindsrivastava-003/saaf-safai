import * as SQLite from 'expo-sqlite';
import type { MediaInfo, MediaType } from '../models/MediaInfo';

/**
 * Persists computed hash/blur/luminance per asset (keyed by id + exact
 * modified timestamp) so a rescan can skip re-decoding anything that
 * hasn't changed since last time — the single biggest lever for "indexing
 * is slow" once a library has already been scanned once.
 */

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
          meanLuminance REAL
        );
      `);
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
 * Returns a cached entry only if `modifiedMs` matches exactly what was
 * cached — any edit/replace of the file changes its modified time and
 * invalidates the cache automatically. `filePath` is supplied fresh each
 * call (not cached) since content URIs aren't guaranteed stable to persist.
 */
export async function getCached(
  id: string,
  modifiedMs: number,
  filePath: string | null,
): Promise<MediaInfo | null> {
  try {
    const db = await getDb();
    const row = await db.getFirstAsync<CacheRow>(
      'SELECT * FROM media_cache WHERE id = ? AND modified = ?',
      [id, modifiedMs],
    );
    return row ? rowToMediaInfo(row, filePath) : null;
  } catch (err) {
    console.warn('[hashCache] getCached failed, treating as miss:', err);
    return null;
  }
}

export async function putCached(info: MediaInfo): Promise<void> {
  try {
    const db = await getDb();
    await db.runAsync(
      `INSERT OR REPLACE INTO media_cache
        (id, modified, type, fileSizeBytes, width, height, durationSeconds, dHash, blurScore, meanLuminance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
      ],
    );
  } catch (err) {
    console.warn('[hashCache] putCached failed (non-fatal, will just re-hash next scan):', err);
  }
}

/** Called after a confirmed delete so the cache doesn't grow unboundedly
 * with entries for files that no longer exist. */
export async function removeCached(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = await getDb();
    const placeholders = ids.map(() => '?').join(',');
    await db.runAsync(`DELETE FROM media_cache WHERE id IN (${placeholders})`, ids);
  } catch (err) {
    console.warn('[hashCache] removeCached failed (non-fatal):', err);
  }
}
