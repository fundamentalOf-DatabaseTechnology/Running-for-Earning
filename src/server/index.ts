import 'dotenv/config';
import { closePool, getPool } from './db';
import { ensureSchema } from './schema';
import { createApp } from './app';

const port = Number(process.env.PORT ?? 4000);

async function main(): Promise<void> {
  // Bootstrap the schema first: stale databases (e.g. missing the
  // welcome-bonus unique index) self-migrate at startup. Fail loudly —
  // the API cannot serve onboarding (AC-11/AC-12) without the schema.
  try {
    await ensureSchema(getPool());
    console.log('schema ensured (users, point_ledger, welcome-bonus index)');
  } catch (error) {
    console.error('FATAL: failed to ensure database schema at startup:', error);
    try {
      await closePool();
    } catch {
      /* ignore pool teardown errors during fatal exit */
    }
    process.exit(1);
  }

  createApp().listen(port, () => {
    console.log(`Running & Rewards API listening on port ${port}`);
  });
}

void main();
