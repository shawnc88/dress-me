import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 10000,
    // The *.db tests share one database, and some sweep or count all of it.
    fileParallelism: !process.env.PAYMENTS_TEST_DATABASE_URL,
  },
});
