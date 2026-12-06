import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist/client', emptyOutDir: true },
  test: {
    // QA owns the suites. Server tests: node env; client component tests: add `// @vitest-environment jsdom`.
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    // DB-backed suites need PostgreSQL 16 and run serially: `npm run test:integration`.
    exclude: ['node_modules/**', 'dist/**', 'tests/integration/**'],
  },
});
