import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Safe local default for the server integration suite (see src/server/README.md);
// override with a real DATABASE_URL when needed. No secrets are committed.
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:54329/running_rewards_test';

afterEach(cleanup);
