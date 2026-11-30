import { Pool } from 'pg';

let pool: Pool | null = null;

/**
 * Lazily created connection pool. The connection string comes from the
 * DATABASE_URL environment variable (see server/.env.example).
 */
export function getPool(): Pool {
  if (pool === null) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env.');
    }
    pool = new Pool({ connectionString });
  }
  return pool;
}

/** Close the pool (used by tests and graceful shutdown). */
export async function closePool(): Promise<void> {
  if (pool !== null) {
    await pool.end();
    pool = null;
  }
}
