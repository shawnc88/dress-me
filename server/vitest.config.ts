import { defineConfig } from 'vitest/config';

// Unit tests run with no database and no Stripe key. config/env.ts validates
// at import time, so the two required vars are injected here rather than in
// every test file.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unit-test/none',
      JWT_SECRET: 'unit-test-secret-at-least-32-chars-long',
      PLUS_SALES_ENABLED: 'true',
      PLUS_PRICE_CENTS: '799',
      PLUS_YEARLY_CENTS: '7999',
      PLUS_DROP_THREADS: '500',
      OFFLIVE_HOLD_DAYS: '14',
    },
  },
});
