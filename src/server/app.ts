import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { adminRouter } from './admin.js';
import { authRouter } from './auth.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { onboardingRouter } from './onboarding.js';
import { profileRouter } from './profile.js';
import { rewardsRouter } from './rewards.js';
import { runsRouter } from './runs.js';
import { staffRouter } from './staff.js';

/** Builds the Express app (no listen, no DB connect): importable by integration tests. */
export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

  const origins = (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin: (origin, cb) => cb(null, origin && origins.includes(origin) ? origin : false),
      credentials: true,
      allowedHeaders: ['Content-Type', 'Idempotency-Key'],
      exposedHeaders: ['Idempotent-Replayed'],
    }),
  );
  // E12 (Sprint 5, R12.5c): POST /api/runs may carry a route (2 000 points ~ 110 kB), so /api/runs gets its own
  // 256 kb JSON parser. It must stay BEFORE the global parser: body-parser skips an already-read body.
  // Every other route keeps 32 kb. Over the limit -> 413 PAYLOAD_TOO_LARGE (errorHandler).
  app.use('/api/runs', express.json({ limit: '256kb' }));
  app.use(express.json({ limit: '32kb' }));

  const api = express.Router();
  api.use('/auth', authRouter);
  api.use('/onboarding', onboardingRouter);
  api.use('/profile', profileRouter);
  api.use('/rewards', rewardsRouter);
  api.use('/runs', runsRouter);
  // E7: multipart parsing (multer) is mounted on the upload route only; express.json above is unchanged.
  api.use('/admin', adminRouter);
  // E11 (Sprint 4): staff voucher validation; its own router so the 403 copy differs from /admin (R11.2).
  api.use('/staff', staffRouter);
  api.use(notFoundHandler);
  app.use('/api', api);

  // Production: serve the built client (same origin, so no CORS needed).
  const clientDir = fileURLToPath(new URL('../client/', import.meta.url));
  if (process.env.NODE_ENV === 'production' && existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile('index.html', { root: clientDir }));
  }

  app.use(errorHandler);
  return app;
}
