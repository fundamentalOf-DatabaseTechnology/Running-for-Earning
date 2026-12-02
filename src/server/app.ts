import express from 'express';
import cors from 'cors';
import { onboardingRouter } from './routes/onboarding';
import { authRouter } from './routes/auth';
import { usersRouter } from './routes/users';
import { profileRouter } from './routes/profile';

/** Express app factory (exported separately from index.ts for tests). */
export function createApp(): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use('/api/onboarding', onboardingRouter);
  app.use('/api/users', usersRouter);
  // KAN-6 (US-03): session-guarded profile + point-ledger read (D2).
  app.use('/api/profile', profileRouter);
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
