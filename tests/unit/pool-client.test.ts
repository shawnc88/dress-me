import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/socket', () => ({ getSocket: () => null, connectSocket: () => null }));

const pool = (status = 'OPEN') => ({ id: 'p1', giftType: 'crown', target: 500, raised: 50, status, expiresAt: new Date().toISOString(), contributors: [] });
const answer = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('club gift requests', () => {
  beforeEach(() => {
    const m = new Map<string, string>([['token', `x.${btoa(JSON.stringify({ userId: 'fan-1' }))}.x`]]);
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the attempt id, and calls every lost or broken answer unconfirmed', async () => {
    const { chipIn, openPool } = await import('../../client/src/lib/pools');
    const ok = answer(200, { pool: pool(), balance: 10, duplicate: true });
    vi.stubGlobal('fetch', ok);
    expect(await chipIn('room', 'p1', 50, 'attempt-1')).toMatchObject({ ok: true, balance: 10, duplicate: true });
    expect(JSON.parse((ok.mock.calls as any)[0][1].body)).toEqual({ threads: 50, attemptId: 'attempt-1' });
    for (const f of [answer(500), answer(502), answer(408), vi.fn(async () => { throw new TypeError('offline'); })]) {
      vi.stubGlobal('fetch', f);
      expect(await chipIn('room', 'p1', 50, 'attempt-1')).toMatchObject({ ok: false, code: 'UNCONFIRMED' });
      expect(await openPool({ streamId: 'room', giftType: 'crown', sendPartial: false, attemptId: 'attempt-1' })).toMatchObject({ code: 'UNCONFIRMED' });
    }
    vi.stubGlobal('fetch', answer(409, { code: 'POOL_CLOSED' }));
    expect(await chipIn('room', 'p1', 50, 'attempt-1')).toMatchObject({ ok: false, status: 409, code: 'POOL_CLOSED' });
  });

  it('finds an unconfirmed chip again after a reload, with its first amount and id', async () => {
    const reload = async () => { vi.resetModules(); return (await import('../../client/src/lib/touch/useSendGuard')).guardFor('pool:p1'); };
    const ids: string[] = [];
    const quote = { giftId: 'chip', label: 'chip of 200', quantity: 1, total: 200 };
    let g = await reload();
    g.run(quote, async (a) => { ids.push(a.attemptId); return 'unknown'; });
    await new Promise((r) => setTimeout(r));
    g = await reload();
    expect(g.unanswered((q) => q.total === 50)).toBeUndefined();
    const again = g.unanswered((q) => q.total > 150)!;
    expect(again).toEqual(quote);
    g.run(again, async (a) => { ids.push(a.attemptId); return 'sent'; });
    await new Promise((r) => setTimeout(r));
    expect(ids[1]).toBe(ids[0]);
    expect(g.unanswered(() => true)).toBeUndefined();
  });
});
