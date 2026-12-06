import { readFile } from 'node:fs/promises';
import pg from 'pg';

/*
 * Type parsers (handoff §0 Serialization):
 *  - 1082 DATE      -> raw "YYYY-MM-DD" string (no timezone shift)
 *  - 1700 NUMERIC   -> JSON number
 *  - 20   INT8      -> JSON number (COALESCE(SUM(int), 0) is bigint; point totals stay far below 2^53)
 * TIMESTAMPTZ stays a JS Date, which JSON-serializes as ISO-8601 UTC.
 */
pg.types.setTypeParser(1082, (v: string) => v);
pg.types.setTypeParser(1700, (v: string) => Number(v));
pg.types.setTypeParser(20, (v: string) => Number(v));

export type DbClient = pg.PoolClient;
export type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({ connectionString, max: Number(process.env.PG_POOL_MAX ?? 10) });
    pool.on('error', (err) => {
      // An idle client errored (e.g. the server restarted). The pool discards it.
      console.error('[db] idle client error:', err.message);
    });
  }
  return pool;
}

/** For tests: inject a pool (e.g. pointing at a throwaway database). */
export function setPool(p: pg.Pool): void {
  pool = p;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

/**
 * Runs `fn` inside BEGIN/COMMIT on a dedicated client (READ COMMITTED).
 * Any throw rolls back. The client is always released (pool hygiene, E4 edge cases).
 */
export async function withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection may be broken; release below destroys it */
    }
    throw err;
  } finally {
    client.release();
  }
}

const SCHEMA_LOCK_KEY = 727_001; // advisory lock so parallel server boots don't race on DDL

/** Applies src/server/schema.sql (idempotent). Called at server startup (handoff §0, ADR-0010). */
export async function ensureSchema(): Promise<void> {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  const client = await getPool().connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [SCHEMA_LOCK_KEY]);
    await client.query(sql);
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [SCHEMA_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}

/** pg error helpers */
export interface PgError extends Error {
  code?: string;
  constraint?: string;
}
export function isUniqueViolation(err: unknown, constraint?: string): err is PgError {
  const e = err as PgError;
  return !!e && e.code === '23505' && (constraint === undefined || e.constraint === constraint);
}
