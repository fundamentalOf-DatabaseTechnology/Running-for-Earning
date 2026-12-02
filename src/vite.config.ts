/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite serves/builds the React client from src/client; the Express +
// PostgreSQL API lives under src/server and its Vitest suite runs in the
// node environment (matched by glob below).
export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    // Bind all interfaces so the Codespaces port proxy can reach the server.
    host: true,
    // Vite >= 5.4.12 blocks requests whose Host header is not localhost
    // (DNS-rebinding protection). The Codespaces forwarded URL
    // (https://<codespace>-5173.app.github.dev) arrives with that host, so it
    // would be blocked and the app would never load. Allow the GitHub dev
    // host domains — safe here: this is a Codespaces test deployment whose
    // forwarded ports are private to the repository owner's session.
    allowedHosts: ['.app.github.dev', '.githubpreview.dev', '.github.dev'],
  },
  preview: {
    host: true,
    allowedHosts: ['.app.github.dev', '.githubpreview.dev', '.github.dev'],
  },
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
