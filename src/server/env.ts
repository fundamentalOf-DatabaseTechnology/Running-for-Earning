import { existsSync } from 'node:fs';

/** Loads .env from the working directory if present (Node >= 21.7 built-in; no dotenv dependency). */
export function loadEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}
