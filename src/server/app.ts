import express from 'express';
import cors from 'cors';
import { onboardingRouter } from './routes/onboarding';
import { authRouter } from './routes/auth';
import { usersRouter } from './routes/users';
import { profileRouter } from './routes/profile';
import { rewardsRouter } from './routes/rewards';

/** Express app factory (exported separately from index.ts for tests). */
export function createApp(): express.Express {
  const app = express();
  // KAN-6 BUG FIX (rework 1): the client (Vite :5173 / Codespaces
  // <name>-5173.app.github.dev) and this API (:4000 / <name>-4000…) are
  // CROSS-ORIGIN in every dev setup. The browser only attaches the
  // httpOnly rr_session cookie to a cross-origin fetch when the request
  // uses credentials: 'include' AND the response opts in with
  // `Access-Control-Allow-Credentials: true` plus the exact request
  // origin (never "*"). `origin: true` reflects the request origin;
  // SameSite=Lax on the cookie still permits these requests because both
  // dev pairs are SAME-SITE (shared registrable domain — ports are not
  // part of a cookie's "site"): localhost:5173 -> localhost:4000 and
  // <x>-5173.app.github.dev -> <x>-4000.app.github.dev.
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json());
  app.use('/api/onboarding', onboardingRouter);
  app.use('/api/users', usersRouter);
  // KAN-6 (US-03): session-guarded profile + point-ledger read (D2).
  app.use('/api/profile', profileRouter);
  // KAN-7 (US-04): session-guarded catalog / redeem / wallet endpoints.
  app.use('/api/rewards', rewardsRouter);
  app.use('/api/auth', authRouter);
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Non-regression (KAN-4): API failures must always be JSON, never an HTML
  // stack (e.g. express.json() rejecting a malformed body).
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const status = typeof error === 'object' && error !== null && 'status' in error && typeof (error as { status: unknown }).status === 'number'
        ? (error as { status: number }).status
        : 500;
      res.status(status).json({ error: status < 500 ? 'Invalid request.' : 'Server error.' });
    },
  );
  return app;
}
