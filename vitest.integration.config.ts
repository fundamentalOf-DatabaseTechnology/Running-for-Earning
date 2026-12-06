import { defineConfig } from 'vitest/config';

/**
 * QA integration suites: the real Express app (listening on an ephemeral port) against a real
 * PostgreSQL 16. Each test recreates the schema (DROP SCHEMA public CASCADE + ensureSchema, A-14),
 * so files must never run in parallel against the same database.
 *
 * DB: TEST_DATABASE_URL, default = the disposable QA container (see .agents/work/handoff.md "QA results").
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:55432/rr_test';

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      NODE_ENV: 'test',
      PG_POOL_MAX: '10',
    },
  },
});
