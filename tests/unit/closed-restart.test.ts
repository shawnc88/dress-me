import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from '../../server/node_modules/jsonwebtoken';

// The sign-in check when the server has just started, and when the database can't be read.
const h = vi.hoisted(() => ({ down: false, reads: 0, under18: ['teen'] }));
vi.mock('../../server/src/services/ageCheck', () => ({
  SUPPORT_EMAIL: 'support@bewithme.live',
  under18UserIds: async () => { h.reads++; if (h.down) throw new Error('no database'); return h.under18; },
}));
vi.mock('../../server/src/utils/prisma', () => ({
  prisma: { user: { findMany: async (a: any) => (a.where.id ? a.where.id.in.map((id: string) => ({ id, username: id, role: 'VIEWER', creatorProfile: null })) : []) } },
}));

describe('closed accounts across a restart', () => {
  let ask: (as: string, optional?: boolean) => Promise<any>;
  let changed: () => void;
  beforeEach(async () => {
    vi.useRealTimers();
    Object.assign(h, { down: false, reads: 0, under18: ['teen'] });
    vi.resetModules(); // a server that has just started: nothing in memory
    const { authenticate, optionalAuth } = await import('../../server/src/middleware/auth');
    const { env } = await import('../../server/src/config/env');
    changed = (await import('../../server/src/services/closedAccounts')).closedAccountsChanged;
    ask = (as, optional) => new Promise((r) => {
      const req: any = { headers: { authorization: `Bearer ${(jwt as any).sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET)}` } };
      void (optional ? optionalAuth : authenticate)(req, {} as any, (e: any) => r(e ? e.statusCode : req.user ? 'in' : 'visitor'));
    });
  });

  it('the first request after a start already knows who is closed', async () => {
    expect([await ask('teen'), await ask('other'), await ask('teen', true), await ask('other', true)]).toEqual([403, 'in', 'visitor', 'in']);
    expect(h.reads).toBe(1);
  });

  it('with nothing known yet nobody gets in, and the answer signs nobody out', async () => {
    h.down = true;
    expect([await ask('teen'), await ask('other'), await ask('other', true)]).toEqual([503, 503, 503]);
    h.down = false;
    expect([await ask('teen'), await ask('other')]).toEqual([403, 'in']);
  });

  it('once known, the last list stands while the database is away', async () => {
    await ask('teen');
    vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] });
    h.down = true;
    expect([await ask('teen'), await ask('other')]).toEqual([403, 'in']);
    expect(h.reads).toBe(2); // and it is not asked again for each request
    changed();
    expect(await ask('teen')).toBe(403);
  });

  it('a change made elsewhere is seen within 15 seconds', async () => {
    expect(await ask('other')).toBe('in');
    h.under18 = ['other'];
    expect(await ask('other')).toBe('in');
    vi.useFakeTimers({ now: Date.now() + 15_001, toFake: ['Date'] });
    expect([await ask('other'), await ask('teen')]).toEqual([403, 'in']);
  });
});
