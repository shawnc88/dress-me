import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Real Postgres only, same switch as coin-purchases.db.test.ts: races between
// payouts, pools and refunds cannot be shown with a mocked client.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/email', () => ({ sendModerationAlert: async () => {} }));
vi.mock('../../server/src/services/notifications', () => ({ notifyGiftReceived: async () => {} }));
// Signature checks have their own tests; here the "JWS" is plain JSON.
vi.mock('../../server/src/services/appleIap', async (original) => ({
  ...(await original<object>()),
  verifyAppleTransaction: (raw: string) => JSON.parse(raw),
}));

describe.skipIf(!isLocal)('payouts, pools and account removal (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { env } = await import('../../server/src/config/env');
  const { flagCreatorForReview } = await import('../../server/src/services/paymentLedger');
  const { creditCoinPurchase, reverseCoinPurchase } = await import('../../server/src/services/coinPurchases');
  const { chipIn, resolveExpiredPool } = await import('../../server/src/services/pools');
  const { threadRouter } = await import('../../server/src/routes/threads');
  const { adminRouter } = await import('../../server/src/routes/admin');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const express = (await import('../../server/node_modules/express')).default;
  const jwt = (await import('../../server/node_modules/jsonwebtoken')).default;

  let server: Server;
  let base: string;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/threads', threadRouter);
    app.use('/admin', adminRouter);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.close();
    await prisma.$disconnect();
  });

  let n = 0;
  const newUser = (over: Record<string, unknown> = {}) => {
    const id = `po${++n}_${Date.now()}`;
    return prisma.user.create({
      data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', ...over } as any,
    });
  };
  // `role` is what the token says; the database may say otherwise.
  const call = async (as: { id: string; role: string }, method: string, path: string, body?: unknown) => {
    const token = jwt.sign({ userId: as.id, role: as.role }, env.JWT_SECRET);
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  let admin: any;
  let star: any;
  let creatorId: string;
  let fan: any;
  const creator = () => prisma.creatorProfile.findUniqueOrThrow({ where: { id: creatorId } });
  const ask = () => call(star, 'POST', '/threads/request-payout', { method: 'wise', handle: 'star@test.local' });
  const pendingId = async () =>
    (await prisma.payoutRequest.findFirstOrThrow({ where: { creatorId, status: 'PENDING' } })).id;

  beforeEach(async () => {
    admin = await newUser({ role: 'ADMIN' });
    star = await newUser({ role: 'CREATOR' });
    fan = await newUser({ threadBalance: 5000 });
    creatorId = (await prisma.creatorProfile.create({ data: { userId: star.id, threadBalance: 4200, isOnboarded: true } })).id;
  });

  it('credits an Apple coin purchase once, to one account, for the full quantity', async () => {
    const tx = { transactionId: `t_${fan.id}`, productId: 'bwm_threads_500', bundleId: env.IOS_BUNDLE_ID, environment: 'Production', quantity: 2 };
    const buy = (as: any, over = {}) =>
      call(as, 'POST', '/threads/apple-iap', { signedTransaction: JSON.stringify({ ...tx, ...over }) });
    const results = await Promise.all(Array.from({ length: 5 }, () => buy(fan)));
    expect(results.every((r) => r.status === 200 && r.body.balance === 6000)).toBe(true);
    expect(results.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect((await buy(star)).body.error.code).toBe('PAYMENT_ALREADY_USED');
    expect((await buy(fan, { transactionId: 'x', bundleId: 'other.app' })).body.error.code).toBe('APPLE_BUNDLE_MISMATCH');
  });

  it('lets only one of several simultaneous payout requests through', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, ask));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.every((r) => [200, 400, 409].includes(r.status))).toBe(true);
    expect((await creator()).threadBalance).toBe(0);
  });

  it('settles a request once when paid and rejected at the same time', async () => {
    await ask();
    const id = await pendingId();
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => call(admin, 'POST', `/admin/payouts/${id}/paid`, {})),
      ...Array.from({ length: 4 }, () => call(admin, 'POST', `/admin/payouts/${id}/reject`, {})),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    const c = await creator();
    const paid = (await prisma.payoutRequest.findUniqueOrThrow({ where: { id } })).status === 'PAID';
    expect([c.threadBalance, c.totalEarnings]).toEqual(paid ? [0, 2000] : [4200, 0]);
  });

  it('needs the admin to acknowledge the current flagged amount', async () => {
    await ask();
    const id = await pendingId();
    const flag = (amountCents: number) =>
      prisma.$transaction((tx) => flagCreatorForReview(tx, { creatorId, paymentKey: `pi_${creatorId}`, reason: 'refund', amountCents }));
    await flag(300);
    expect((await call(admin, 'POST', `/admin/payouts/${id}/paid`, {})).body.error.code).toBe('REVIEW_REQUIRED');
    await flag(500);
    expect((await call(admin, 'POST', `/admin/payouts/${id}/paid`, { acknowledgedReviewCents: 300 })).status).toBe(409);
    expect((await creator()).totalEarnings).toBe(0);
    expect((await call(admin, 'POST', `/admin/payouts/${id}/paid`, { acknowledgedReviewCents: 500 })).status).toBe(200);
    expect(await prisma.payoutReviewFlag.count({ where: { creatorId, status: 'OPEN' } })).toBe(0);
    expect(await prisma.payoutRequest.findUnique({ where: { id } })).toMatchObject({ reviewAmountCents: 500, reviewedBy: admin.id });
  });

  it('shows how much of the gifts came from accounts without a coin purchase', async () => {
    const payer = await newUser();
    await creditCoinPurchase({ userId: payer.id, threads: 500, amountCents: 499, provider: 'STRIPE', paymentKey: `pi_${payer.id}` });
    const g = { creatorId, giftType: 'rose' };
    await prisma.gift.createMany({ data: [{ ...g, senderId: payer.id, threads: 100 }, { ...g, senderId: fan.id, threads: 300 }] });
    await ask();
    const { body } = await call(admin, 'GET', '/admin/payouts?status=PENDING');
    expect(body.requests.find((r: any) => r.creatorId === creatorId).giftSources).toMatchObject({
      giftedThreads: 400, unpaidThreads: 300, senders: 2, unpaidSenders: 1,
    });
  });

  it('uses the role in the database, not the one in the token', async () => {
    await ask();
    const id = await pendingId();
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'VIEWER' } });
    expect((await call(admin, 'GET', '/admin/payouts')).status).toBe(403);
    expect((await call(admin, 'POST', `/admin/payouts/${id}/paid`, {})).status).toBe(403);
  });

  it('does not let a moderator change an admin', async () => {
    const mod = await newUser({ role: 'MODERATOR' });
    expect((await call(mod, 'PATCH', `/admin/users/${admin.id}/role`, { role: 'VIEWER' })).status).toBe(403);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).role).toBe('ADMIN');
    expect((await call(mod, 'PATCH', `/admin/users/${fan.id}/role`, { role: 'CREATOR' })).status).toBe(200);
  });

  it('keeps gifts held, and refunds traceable, after the sender is removed', async () => {
    const paymentKey = `pi_${fan.id}`;
    await creditCoinPurchase({ userId: fan.id, threads: 1000, amountCents: 999, provider: 'STRIPE', paymentKey });
    const stream = await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } });
    const sent = await call(fan, 'POST', '/threads/gift', { streamId: stream.id, giftType: 'crown' });
    expect(sent.status).toBe(200);
    const held = async () => (await call(star, 'GET', '/threads/payouts')).body;
    const before = await held();
    expect(before.heldThreads).toBe(sent.body.gift.threads);
    expect((await call(admin, 'DELETE', `/admin/users/${fan.id}`)).body).toMatchObject({ deleted: true, anonymized: true });
    expect(await held()).toMatchObject({ heldThreads: before.heldThreads, withdrawable: before.withdrawable });
    const r = await reverseCoinPurchase({
      reversalId: `refund_${paymentKey}`, paymentKey, provider: 'STRIPE', kind: 'REFUND', status: 'FINAL', occurredAt: new Date(),
    });
    expect(r.flaggedCreatorIds).toEqual([creatorId]);
    const blank = await newUser();
    await call(admin, 'DELETE', `/admin/users/${blank.id}`);
    expect(await prisma.user.count({ where: { id: blank.id } })).toBe(0);
  });

  it('never loses a chip that lands while the pool is resolving', async () => {
    const stream = await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } });
    const fans = await Promise.all(Array.from({ length: 4 }, () => newUser({ threadBalance: 1000 })));
    await prisma.fanClubMember.createMany({ data: fans.map((f) => ({ creatorId, userId: f.id })) });
    for (let round = 0; round < 12; round++) {
      const start = (await creator()).threadBalance;
      const total = async () =>
        (await prisma.user.aggregate({ where: { id: { in: fans.map((f) => f.id) } }, _sum: { threadBalance: true } }))._sum.threadBalance!;
      const fansBefore = await total();
      const pool = await prisma.giftPool.create({
        data: {
          streamId: stream.id, creatorId, openerId: fans[0].id, giftType: 'crown', target: 500,
          sendPartial: round % 2 === 0, expiresAt: new Date(Date.now() + 60_000),
        } as any,
      });
      await chipIn(pool.id, fans[0].id, 20);
      await Promise.allSettled([
        ...fans.slice(1).map((f) => chipIn(pool.id, f.id, 30)),
        resolveExpiredPool(pool.id),
      ]);
      await resolveExpiredPool(pool.id);
      expect((await prisma.giftPool.findUniqueOrThrow({ where: { id: pool.id } })).status).not.toBe('OPEN');
      const gained = (await creator()).threadBalance - start;
      expect(fansBefore - (await total())).toBe(gained);
      const gifts = await prisma.gift.findMany({ where: { poolId: pool.id } });
      expect(gifts.reduce((s, x) => s + x.threads, 0)).toBe(gained);
      expect(gifts.every((x) => x.holdUntil && x.holdUntil > new Date())).toBe(true);
    }
  });
});
