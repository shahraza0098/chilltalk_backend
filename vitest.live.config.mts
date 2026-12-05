import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Integration tests against real services (ClamAV on CLAMD_HOST, Supabase Storage). */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.live.test.ts'],
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
