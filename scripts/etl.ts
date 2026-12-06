/**
 * E8 (Sprint 3): nightly points ETL CLI. `npm run etl` (tsx). Logic lives in src/server/etl.ts.
 *
 * Prints ONE JSON line to stdout. Exit codes (R8.11):
 *   0 succeeded (including a no-op run)   1 failed (rolled back)
 *   2 configuration error                 3 skipped (another run holds advisory lock 727002)
 *
 * Schedule (R8.12): 30 2 * * * cd /app && npm run etl >> /var/log/rr-etl.log 2>&1
 */
import { closePool } from '../src/server/db.js';
import { loadEnv } from '../src/server/env.js';
import { EtlConfigError, readGapSweepIds, runEtl, type EtlResult } from '../src/server/etl.js';

const EXIT: Record<EtlResult['status'], number> = { succeeded: 0, failed: 1, skipped: 3 };

async function main(): Promise<number> {
  loadEnv();
  let gapSweepIds: number;
  try {
    if (!process.env.DATABASE_URL) throw new EtlConfigError('DATABASE_URL is not set');
    gapSweepIds = readGapSweepIds();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(JSON.stringify({ status: 'config_error', error: message }));
    console.error(`[etl] configuration error: ${message}`);
    return 2;
  }

  try {
    const result = await runEtl({ gapSweepIds });
    console.log(JSON.stringify(result));
    if (result.status === 'failed') console.error(`[etl] failed: ${result.error}`);
    return EXIT[result.status];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof EtlConfigError ? 2 : 1;
    console.log(JSON.stringify({ status: code === 2 ? 'config_error' : 'failed', error: message }));
    console.error(`[etl] ${code === 2 ? 'configuration error' : 'failed'}: ${message}`);
    return code;
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`[etl] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
