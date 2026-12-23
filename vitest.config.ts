import { defineConfig } from 'vitest/config';

export default defineConfig({
  // For the tests that open real screens. They run as the app builds them.
  resolve: { alias: { '@/': new URL('./client/src/', import.meta.url).pathname } },
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 10000,
    // The *.db tests share one database, and some sweep or count all of it.
    fileParallelism: !process.env.PAYMENTS_TEST_DATABASE_URL,
  },
});
