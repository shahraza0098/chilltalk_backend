import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Next.js enforces `import 'server-only'` in its compiler; outside it (tests) it is a no-op.
      'server-only': fileURLToPath(new URL('./node_modules/next/dist/compiled/server-only/empty.js', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Live tests need a running ClamAV and Supabase Storage; run them with `pnpm test:live`.
    exclude: ['src/**/*.live.test.ts', 'node_modules/**'],
  },
});
