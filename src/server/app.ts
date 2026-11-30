import express from 'express';
import cors from 'cors';
import { onboardingRouter } from './routes/onboarding';
import { usersRouter } from './routes/users';

/** Express app factory (exported separately from index.ts for tests). */
export function createApp(): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use('/api/onboarding', onboardingRouter);
  app.use('/api/users', usersRouter);
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  return app;
}
