import { afterEach, expect, it, vi } from 'vitest';

// A limit left empty in the Render dashboard arrives as '' and must not mean "nobody".
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it.each([
  ['', 25, 3],
  ['  ', 25, 3],
  ['0', 0, 0],
  ['7', 7, 7],
])('ID check limits set to "%s"', async (value, people, tries) => {
  vi.resetModules();
  vi.stubEnv('PAYOUT_ID_CHECK_MONTHLY_MAX', value);
  vi.stubEnv('PAYOUT_ID_CHECK_MAX_TRIES', value);
  const { env } = await import('../../server/src/config/env');
  expect([env.PAYOUT_ID_CHECK_MONTHLY_MAX, env.PAYOUT_ID_CHECK_MAX_TRIES]).toEqual([people, tries]);
});
