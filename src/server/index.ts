import { loadEnv } from './env.js';
import { createApp } from './app.js';
import { closePool, ensureSchema } from './db.js';

loadEnv();

async function main(): Promise<void> {
  await ensureSchema();
  const port = Number(process.env.PORT ?? 4000);
  const server = createApp().listen(port, () => {
    console.log(`[api] listening on http://localhost:${port} (NODE_ENV=${process.env.NODE_ENV ?? 'development'})`);
  });
  const shutdown = () => {
    server.close(() => {
      void closePool().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] failed to start:', err);
  process.exit(1);
});
