import * as SQLite from 'expo-sqlite';
import { profiler } from '../scanProfiler';
import { EMBEDDING_DIM, MODEL_VERSION } from './aiConfig';

/**
 * Persistent storage for image embeddings.
 *
 * Embeddings are the most expensive artefact the app produces — far costlier
 * than a dHash — so they must survive app restarts. Stored in the same
 * SQLite database as the hash cache (not a disposable cache directory, which
 * Android may reclaim at any time) and keyed by asset + modified time +
 * model version, so any of those changing recomputes rather than silently
 * comparing vectors that are not comparable.
 *
 * Storage format: 1024 float32 values would be 4 KB per asset (~36 MB for
 * 9,000 assets). Each value is instead quantised to one signed byte, giving
 * 1 KB per asset (~9 MB). The vectors are L2-normalised so components sit
 * well within [-1, 1]; at that range a 1/127 step costs a few thousandths of
 * cosine similarity, which is far below the 0.95 merge threshold and
 * therefore cannot change a grouping decision.
 */

const TABLE = `CREATE TABLE IF NOT EXISTS media_embeddings (
  asset_id TEXT NOT NULL,
  modified INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  dim INTEGER NOT NULL,
  embedding BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (asset_id, model_version)
)`;

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync('space_cleaner_cache.db').then(async (db) => {
      await db.execAsync(TABLE);
      return db;
    });
  }
  return dbPromise;
}

/**
 * float32 -> int8, scaled by the vector's own largest component.
 *
 * Scaling to a fixed [-1, 1] range is the obvious approach and wastes almost
 * all of the precision: an L2-normalised 1024-d vector has components around
 * ±0.03, so a fixed scale uses roughly 13 of the 255 available levels and
 * measured a self-similarity of only 0.9973 after a round trip. Dividing by
 * the per-vector maximum spreads the values across the full byte range and
 * pushes that error into the noise.
 *
 * The scale factor deliberately is NOT stored: cosine similarity depends
 * only on direction, and dequantisation re-normalises, so the magnitude is
 * recovered for free. That keeps the row at exactly `dim` bytes.
 */
export function quantizeEmbedding(v: Float32Array): Uint8Array {
  const out = new Uint8Array(v.length);
  let maxAbs = 0;
  for (let i = 0; i < v.length; i++) {
    const a = Math.abs(v[i]);
    if (a > maxAbs) maxAbs = a;
  }
  // An all-zero vector has no direction; store it as zeros rather than
  // dividing by zero.
  if (maxAbs < 1e-12) return out.fill(128);

  for (let i = 0; i < v.length; i++) {
    const scaled = Math.max(-127, Math.min(127, Math.round((v[i] / maxAbs) * 127)));
    // Biased by +128 so the byte is unsigned, which SQLite BLOBs round-trip
    // cleanly.
    out[i] = scaled + 128;
  }
  return out;
}

/** int8 -> float32, re-normalised so quantisation error cannot make ‖v‖ drift
 * away from 1 and quietly bias every cosine comparison downward. */
export function dequantizeEmbedding(bytes: Uint8Array): Float32Array {
  const out = new Float32Array(bytes.length);
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    const val = (bytes[i] - 128) / 127;
    out[i] = val;
    sum += val * val;
  }
  const norm = Math.sqrt(sum);
  if (norm > 1e-12) {
    for (let i = 0; i < out.length; i++) out[i] /= norm;
  }
  return out;
}

// expo-sqlite binds/returns BLOBs as Uint8Array, so no base64 hop is needed.

export interface EmbeddingRow {
  asset_id: string;
  modified: number;
  model_version: string;
  dim: number;
  embedding: Uint8Array;
}

/**
 * Loads every embedding for the current model version in one query.
 *
 * Mirrors the deliberate design of the hash cache: per-row lookups measured
 * at 45% of total worker time before that was fixed, and this table is read
 * in the same all-at-once pattern.
 */
export async function preloadEmbeddings(): Promise<Map<string, { modified: number; vec: Float32Array }>> {
  const started = Date.now();
  const map = new Map<string, { modified: number; vec: Float32Array }>();
  try {
    const db = await getDb();
    const rows = await db.getAllAsync<EmbeddingRow>(
      'SELECT asset_id, modified, dim, embedding FROM media_embeddings WHERE model_version = ?',
      [MODEL_VERSION],
    );
    for (const row of rows) {
      if (row.dim !== EMBEDDING_DIM) continue; // stale shape, treat as miss
      const bytes = row.embedding instanceof Uint8Array ? row.embedding : new Uint8Array(row.embedding);
      map.set(row.asset_id, { modified: row.modified, vec: dequantizeEmbedding(bytes) });
    }
  } catch (err) {
    console.warn('[ai] preloadEmbeddings failed, treating all as misses:', err);
  } finally {
    profiler.add('aiCacheRead', Date.now() - started);
  }
  return map;
}

export interface EmbeddingWrite {
  assetId: string;
  modified: number;
  vec: Float32Array;
}

/** Writes a batch in one transaction — same rationale as the hash cache:
 * per-row commits meant one fsync per asset. */
export async function putEmbeddings(entries: EmbeddingWrite[]): Promise<void> {
  if (entries.length === 0) return;
  const started = Date.now();
  try {
    const db = await getDb();
    const now = Date.now();
    await db.withTransactionAsync(async () => {
      const stmt = await db.prepareAsync(
        `INSERT OR REPLACE INTO media_embeddings
           (asset_id, modified, model_version, dim, embedding, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      try {
        for (const e of entries) {
          await stmt.executeAsync([
            e.assetId,
            e.modified,
            MODEL_VERSION,
            e.vec.length,
            quantizeEmbedding(e.vec),
            now,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  } catch (err) {
    // Non-fatal: a lost write only costs recomputation next scan, and must
    // never fail a scan that has already done the expensive work.
    console.warn(`[ai] putEmbeddings(${entries.length}) failed:`, err);
  } finally {
    profiler.add('aiCacheWrite', Date.now() - started);
  }
}

/** Drops embeddings for deleted assets so the table cannot grow unboundedly. */
export async function removeEmbeddings(assetIds: string[]): Promise<void> {
  if (assetIds.length === 0) return;
  try {
    const db = await getDb();
    const CHUNK = 500; // stay under SQLite's variable limit
    for (let i = 0; i < assetIds.length; i += CHUNK) {
      const slice = assetIds.slice(i, i + CHUNK);
      await db.runAsync(
        `DELETE FROM media_embeddings WHERE asset_id IN (${slice.map(() => '?').join(',')})`,
        slice,
      );
    }
  } catch (err) {
    console.warn('[ai] removeEmbeddings failed (non-fatal):', err);
  }
}

/** Clears embeddings from superseded model versions. */
export async function pruneOldModelVersions(): Promise<number> {
  try {
    const db = await getDb();
    const result = await db.runAsync('DELETE FROM media_embeddings WHERE model_version != ?', [
      MODEL_VERSION,
    ]);
    if (result.changes > 0) {
      console.log(`[ai] pruned ${result.changes} embedding(s) from older model versions`);
    }
    return result.changes;
  } catch (err) {
    console.warn('[ai] pruneOldModelVersions failed:', err);
    return 0;
  }
}

export async function embeddingCount(): Promise<number> {
  try {
    const db = await getDb();
    const row = await db.getFirstAsync<{ n: number }>(
      'SELECT COUNT(*) as n FROM media_embeddings WHERE model_version = ?',
      [MODEL_VERSION],
    );
    return row?.n ?? 0;
  } catch {
    return 0;
  }
}
