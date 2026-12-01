import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Pool } from 'pg';

/**
 * Schema bootstrap: applies the idempotent schema (CREATE TABLE IF NOT
 * EXISTS + CREATE INDEX IF NOT EXISTS in src/server/schema.sql) so stale
 * databases (e.g. created before the welcome-bonus index existed) are
 * migrated automatically at server startup — no manual psql step.
 *
 * Callers must treat a failure as fatal: the API cannot serve onboarding
 * (AC-11/AC-12) without the schema, and the welcome-bonus insert's
 * ON CONFLICT clause requires the partial unique index to exist.
 */

function findSchemaSql(): string {
  // npm --prefix src runs with cwd=src; a repo-root start has cwd=repo.
  const candidates = [
    resolve(process.cwd(), 'server', 'schema.sql'),
    resolve(process.cwd(), 'src', 'server', 'schema.sql'),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      `schema.sql not found — looked in: ${candidates.join('; ')}. Run from the repo root or src/.`,
    );
  }
  return found;
}

export async function ensureSchema(pool: Pool): Promise<void> {
  const schemaPath = findSchemaSql();
  const sql = readFileSync(schemaPath, 'utf8');
  await pool.query(sql);
}
