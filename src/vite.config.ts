/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite serves/builds the React client from src/client; the Express +
// PostgreSQL API lives under src/server and its Vitest suite runs in the
// node environment (matched by glob below).
export default defineConfig({
  root: 'client',
  plugins: [react()],
  test: {
    environment: 'jsdom',
    environmentMatchGlobs: [['**/server/**/*.test.ts', 'node']],
    setupFiles: './test/setup.ts',
    globals: true,
    css: false,
    // Server integration suites share one PostgreSQL test database; their
    // TRUNCATEs would race if the files ran in parallel workers.
    fileParallelism: false,
    include: [
      '**/*.{test,spec}.?(c|m)[jt]s?(x)',
      '../server/**/*.{test,spec}.?(c|m)[jt]s?(x)',
    ],
  },
});
