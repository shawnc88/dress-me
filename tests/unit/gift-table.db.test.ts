import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { countUp } from '../../client/src/lib/studio/countUp';
import { moneyOf } from '../../client/src/lib/creatorMoney';

// Real Postgres only, same switch as payouts.db.test.ts.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/email', () => ({ sendModerationAlert: async () => {} }));
vi.mock('../../server/src/services/notifications', () => ({ notifyGiftReceived: async () => {} }));

describe.skipIf(!isLocal)('the gift table and the money on it (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { env } = await import('../../server/src/config/env');
  const { threadRouter } = await import('../../server/src/routes/threads');
  const { creatorRouter } = await import('../../server/src/routes/creators');
  const { engagementRouter } = await import('../../server/src/routes/engagement');
  const { adminRouter } = await import('../../server/src/routes/admin');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { getStreamEarningsBreakdown } = await import('../../server/src/services/earningsEngine');
  const express = (await import('../../server/node_modules/express')).default;
  const jwt = (await import('../../server/node_modules/jsonwebtoken')).default;

  let server: Server, base: string, n = 0;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/threads', threadRouter); app.use('/creators', creatorRouter); app.use('/engagement', engagementRouter); app.use('/admin', adminRouter);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { server.close(); await prisma.$disconnect(); });

  const newUser = (role = 'VIEWER') => {
    const id = `gt${++n}_${Date.now()}`;
    return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', role } as any });
  };
  const call = async (as: any, path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(base + path, {
      method, body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(as && { Authorization: `Bearer ${jwt.sign({ userId: as.id, role: as.role }, env.JWT_SECRET)}` }) },
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };

  let star: any, creatorId: string, fans: any[], admin: any;
  const later = () => new Date(Date.now() + 5 * 86_400_000), before = () => new Date(Date.now() - 86_400_000);
  /** Gifts arrive the way the app writes them: the rows, and the balance. */
  const give = async (rows: { giftType: string; threads: number; quantity?: number; poolId?: string; holdUntil?: Date | null; streamId?: string; from?: number }[], to = creatorId) => {
    await prisma.gift.createMany({ data: rows.map(({ from = 0, ...r }) => ({ ...r, creatorId: to, senderId: fans[from].id })) });
    await prisma.creatorProfile.update({ where: { id: to }, data: { threadBalance: { increment: rows.reduce((s, r) => s + r.threads, 0) } } });
  };
  const ask = () => call(star, '/threads/request-payout', 'POST', { method: 'wise', handle: 'star@test.local' });
  const settle = async (how: 'paid' | 'reject') => {
    const r = await prisma.payoutRequest.findFirstOrThrow({ where: { creatorId, status: 'PENDING' } });
    expect((await call(admin, `/admin/payouts/${r.id}/${how}`, 'POST', {})).status).toBe(200);
  };
  /** Every screen that shows this creator's money, against each other and against what a payout would take. */
  const agree = async () => {
    const [t, p] = await Promise.all([call(star, '/creators/me/gift-table'), call(star, '/threads/payouts')]);
    expect(t.status).toBe(200);
    for (const k of ['balance', 'heldThreads', 'nextClearAt', 'holdDays', 'payoutRate', 'paidOutCents']) expect(t.body.money[k]).toEqual(p.body[k]);
    const studio = moneyOf(t.body.money), count = countUp(t.body);
    expect(count.money).toEqual(studio);
    expect(moneyOf(p.body)).toEqual(studio);
    expect(studio.available).toBe(p.body.withdrawable);
    expect(count.lines.reduce((s, l) => s + l.threads, 0)).toBe(studio.available);
    return { ...studio, table: t.body, count };
  };

  beforeEach(async () => {
    [admin, star, ...fans] = await Promise.all([newUser('ADMIN'), newUser('CREATOR'), newUser(), newUser(), newUser(), newUser()]);
    creatorId = (await prisma.creatorProfile.create({ data: { userId: star.id, isOnboarded: true } })).id;
  });

  it('counts quantity, counts a club gift once, splits by hold, and keeps creators apart', async () => {
    const other = await newUser('CREATOR');
    const otherId = (await prisma.creatorProfile.create({ data: { userId: other.id } })).id;
    await give([{ giftType: 'diamond', threads: 1000 }], otherId);
    await give([
      { giftType: 'rose', threads: 100, quantity: 10, holdUntil: before() },
      { giftType: 'rose', threads: 10, holdUntil: later() },
      ...[0, 1, 2, 3].map((from) => ({ giftType: 'crown', threads: 125, poolId: `p_${creatorId}`, holdUntil: later(), from })),
    ]);
    const r = await call(star, '/creators/me/gift-table');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.body.received).toEqual([{ type: 'crown', count: 1, threads: 500 }, { type: 'rose', count: 11, threads: 110 }]);
    expect(r.body.held).toEqual([{ type: 'crown', count: 1, threads: 500 }, { type: 'rose', count: 1, threads: 10 }]);
    expect(r.body.money).toMatchObject({ balance: 610, heldThreads: 510, receivedThreads: 610 });
    expect(JSON.stringify(r.body)).not.toContain(fans[0].id);
    expect((await call(null, '/creators/me/gift-table')).status).toBe(401);
    expect((await call(fans[0], '/creators/me/gift-table')).status).toBe(403);
  });

  it('uses the same counts on analytics, earnings, one show and the profile, with threads as stored', async () => {
    const s = await prisma.stream.create({ data: { creatorId, title: 'x', status: 'ENDED', startedAt: before(), endedAt: new Date() } as any });
    await give([{ giftType: 'rose', threads: 100, quantity: 10, streamId: s.id }, ...[0, 1].map((from) => ({ giftType: 'crown', threads: 250, poolId: `q_${creatorId}`, streamId: s.id, from }))]);
    const want = [{ type: 'crown', count: 1, threads: 500 }, { type: 'rose', count: 10, threads: 100 }];
    const [a, e, w, b] = await Promise.all([
      call(star, '/creators/analytics'), call(star, '/engagement/earnings-summary'), call(null, `/creators/${star.username}/gift-wall`), getStreamEarningsBreakdown(s.id)]);
    expect(a.body.giftsByType).toEqual(want);
    expect(a.body.recentStreams[0].gifts).toEqual({ count: 11, threads: 600 });
    expect(e.body.streams[0]).toMatchObject({ giftCount: 11, netCents: 286 });
    expect(e.body.summary).toMatchObject({ totalGiftCount: 11, totalNetUsd: '2.86' });
    expect(w.body.topGifts).toEqual([{ giftType: 'rose', count: 10 }, { giftType: 'crown', count: 1 }]);
    expect(w.body.week.threads).toBe(600);
    expect(b).toMatchObject({ giftTypeBreakdown: want, totalGifts: 11, totalThreads: 600, totalUsd: '2.86' });
    expect(b!.topSupporters.map((p) => p.giftCount).sort()).toEqual([1, 11]);
    // The live counts and one show's earnings use it too.
    const [m, one] = await Promise.all([call(star, `/engagement/${s.id}/metrics`), call(star, `/engagement/earnings/${s.id}`)]);
    expect(m.body.metrics).toMatchObject({ gifts: 11, giftThreads: 600 });
    expect(one.body.earnings).toMatchObject({ giftCount: 11, netCents: 286 });
  });

  it('gifts while away: ten Roses in one send are ten gifts from one person', async () => {
    await give([{ giftType: 'rose', threads: 100, quantity: 10 }]);
    await prisma.gift.updateMany({ where: { creatorId }, data: { surface: 'profile' } });
    expect((await call(star, '/threads/away')).body).toMatchObject({ giftCount: 10, fanCount: 1, totalThreads: 100 });
  });

  it('agrees to the cent with no gifts, all on hold, part cleared, and through a payout', async () => {
    expect(await agree()).toMatchObject({ available: 0, held: 0 });
    await give([{ giftType: 'crown', threads: 1000, quantity: 2, holdUntil: later() }]);
    expect(await agree()).toMatchObject({ available: 0, heldUsd: '4.76' });
    expect((await ask()).status).toBe(400);

    await give([{ giftType: 'diamond', threads: 3000, quantity: 3, holdUntil: before() }, { giftType: 'heart', threads: 1 }]);
    const ready = await agree();
    expect(ready.availableUsd).toBe('14.29');
    const paid = await ask();
    expect(paid.body).toMatchObject({ payoutUsd: ready.availableUsd, threadsDeducted: ready.available });
    expect(await agree()).toMatchObject({ available: 0, heldUsd: '4.76', table: { money: { pendingThreads: 3001 } } });

    await settle('reject');
    expect(await agree()).toMatchObject({ availableUsd: '14.29', table: { money: { pendingThreads: 0 } } });
    await ask(); await settle('paid');
    expect(await agree()).toMatchObject({ available: 0, table: { money: { paidThreads: 3001, paidOutCents: 1429 } } });
  });

  it('a refund: names the change, and never shows more on hold than there is', async () => {
    await give([{ giftType: 'crown', threads: 2500, quantity: 5, holdUntil: before() }, { giftType: 'rose', threads: 500, quantity: 50, holdUntil: later() }]);
    const take = (threads: number) => prisma.creatorProfile.update({ where: { id: creatorId }, data: { threadBalance: { decrement: threads } } });
    await take(400);
    const after = await agree();
    expect(after.available).toBe(2100);
    expect(after.count.lines.find((l) => l.key === 'other')!.threads).toBe(-400);
    await take(2300);
    expect(await agree()).toMatchObject({ held: 300, available: 0, count: { steps: [] } });
    expect((await ask()).status).toBe(400);
  });
});
