import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

// Same rule as coin-purchases.db.test.ts: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!isLocal)('rewards, expiry and Plus checkout (database)', async () => {
  if (!isLocal) return;
  const { default: express } = await import('../../server/node_modules/express');
  const { default: jwt } = await import('../../server/node_modules/jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { viralRouter } = await import('../../server/src/routes/viral');
  const { growthRouter } = await import('../../server/src/routes/growth');
  const { creatorTierRouter } = await import('../../server/src/routes/creatorTiers');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { expireSubscriptions } = await import('../../server/src/services/subscriptionExpiry');
  const { isPlus } = await import('../../server/src/services/plus');
  const { createPlusCheckout } = await import('../../server/src/services/plusCheckout');

  let server: Server;
  let base: string;
  let n = 0;
  const newUser = (createdAt = new Date(), over = {}) => {
    const id = `gr_${Date.now()}_${++n}`;
    return prisma.user.create({
      data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', createdAt, ...over },
    });
  };
  const balance = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).threadBalance;
  const call = async (userId: string, method: string, path: string, body?: unknown) => {
    const token = jwt.sign({ userId, role: 'CREATOR' }, env.JWT_SECRET);
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const invite = async (userId: string) => (await call(userId, 'POST', '/viral/referral', {})).body.code as string;
  const claim = (userId: string, code: string) => call(userId, 'POST', `/viral/referral/${code}/claim`);

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/viral', viralRouter);
    app.use('/growth', growthRouter);
    app.use('/tiers', creatorTierRouter);
    app.use(errorHandler);
    await new Promise<void>((done) => { server = app.listen(0, done); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
  });

  it('pays one new friend once, across simultaneous claims of two codes', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const codes = [await invite(a.id), await invite(b.id)];
    const friend = await newUser();
    const results = await Promise.all([...codes, ...codes, ...codes].map((c) => claim(friend.id, c)));
    expect(results.filter((r) => r.body.rewarded)).toHaveLength(1);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await balance(friend.id)).toBe(25);
    expect((await balance(a.id)) + (await balance(b.id))).toBe(50);
  });

  it('one link pays for each new friend, and the stats agree', async () => {
    const host = await newUser();
    const code = await invite(host.id);
    expect(await invite(host.id)).toBe(code);
    for (let i = 0; i < 2; i++) expect((await claim((await newUser()).id, code)).body.rewarded).toBe(true);
    expect(await balance(host.id)).toBe(100);
    expect(await invite(host.id)).toBe(code);
    expect((await call(host.id, 'GET', '/viral/stats')).body.summary).toMatchObject({ totalJoins: 2, totalRewards: 100 });
  });

  it('pays nothing for existing accounts, own links, or accounts older than a week', async () => {
    const existing = await newUser(new Date(Date.now() - DAY));
    const host = await newUser();
    const code = await invite(host.id);
    expect((await claim(existing.id, code)).body.rewarded).toBe(false);
    expect((await claim(host.id, code)).status).toBe(400);
    await prisma.referral.update({ where: { code }, data: { createdAt: new Date(Date.now() - 30 * DAY) } });
    const late = await newUser(new Date(Date.now() - 8 * DAY));
    expect((await claim(late.id, code)).body.rewarded).toBe(false);
    expect(await balance(host.id)).toBe(0);
  });

  it('stops paying a referrer after 20 in 30 days, even when claims race', async () => {
    const host = await newUser();
    const code = await invite(host.id);
    await prisma.threadReward.createMany({
      data: Array.from({ length: 18 }, (_, i) => ({ userId: host.id, rewardKey: `referral:referrer:x${i}`, threads: 50 })),
    });
    const friends = await Promise.all(Array.from({ length: 5 }, () => newUser()));
    const results = await Promise.all(friends.map((f) => claim(f.id, code)));
    expect(results.filter((r) => r.body.rewarded)).toHaveLength(2);
    expect(await balance(host.id)).toBe(100);
  });

  it('pays the daily streak once and continues it the next day', async () => {
    const user = await newUser();
    const results = await Promise.all(Array.from({ length: 6 }, () => call(user.id, 'POST', '/growth/streak-checkin')));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await balance(user.id)).toBe(5);
    await prisma.threadReward.deleteMany({ where: { userId: user.id } });
    await prisma.userStreak.update({
      where: { userId: user.id },
      data: { currentStreak: 2, lastActiveDate: new Date(Date.now() - DAY).toISOString().slice(0, 10) },
    });
    expect((await call(user.id, 'POST', '/growth/streak-checkin')).body).toMatchObject({ reward: 15, isNewStreak: false });
    expect(await balance(user.id)).toBe(20);
  });

  it('a new tier price drops the cached Stripe price; other edits keep it', async () => {
    const user = await newUser();
    const creator = await prisma.creatorProfile.create({ data: { userId: user.id } });
    const tier = await prisma.creatorTier.create({
      data: { creatorId: creator.id, name: 'VIP', priceCents: 1999, stripePriceId: 'price_old' },
    });
    const edit = async (body: object) => (await call(user.id, 'PUT', `/tiers/${tier.id}`, body)).body.tier.stripePriceId;
    expect(await edit({ description: 'Hi', priceCents: 1999 })).toBe('price_old');
    expect(await edit({ priceCents: 2499 })).toBeNull();
  });

  it('ends lapsed memberships and Plus, and leaves live ones alone', async () => {
    const owner = await newUser();
    const creator = await prisma.creatorProfile.create({ data: { userId: owner.id } });
    const tier = await prisma.creatorTier.create({ data: { creatorId: creator.id, name: 'VIP', priceCents: 1999 } });
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const cases: [any, string][] = [
      [{ status: 'ACTIVE', currentPeriodEnd: ago(4) }, 'CANCELED'],
      [{ status: 'ACTIVE', currentPeriodEnd: ago(1) }, 'ACTIVE'],
      [{ status: 'ACTIVE', currentPeriodEnd: ago(1), cancelAtPeriodEnd: true }, 'CANCELED'],
      [{ status: 'ACTIVE', currentPeriodEnd: null }, 'ACTIVE'],
      [{ status: 'ACTIVE', currentPeriodEnd: ago(-5) }, 'ACTIVE'],
    ];
    const rows = [];
    for (const [i, [data]] of cases.entries()) {
      const user = await newUser();
      const provider = i % 2 ? 'STRIPE' as const : 'APPLE_IAP' as const;
      await prisma.fanSubscription.create({ data: { userId: user.id, creatorId: creator.id, tierId: tier.id, provider, ...data } });
      await prisma.subscription.create({ data: { userId: user.id, tier: 'PLUS', provider, ...data } });
      rows.push(user.id);
    }
    await expireSubscriptions();
    for (const [i, [, want]] of cases.entries()) {
      const fan = await prisma.fanSubscription.findFirstOrThrow({ where: { userId: rows[i] } });
      const plus = await prisma.subscription.findUniqueOrThrow({ where: { userId: rows[i] } });
      expect([fan.status, plus.status, await isPlus(rows[i])]).toEqual([want, want, want === 'ACTIVE']);
    }
  });

  it('never leaves two payable Plus checkouts, and refuses a second subscription', async () => {
    const user = await newUser();
    const customers: any[] = [];
    const sessions: any[] = [];
    const subs: any[] = [];
    const stripe: any = {
      customers: {
        list: async () => ({ data: customers }),
        create: async (p: any) => { const c = { id: `cus_${customers.length}`, ...p }; customers.push(c); return c; },
      },
      subscriptions: { list: async () => ({ data: subs }), retrieve: async (id: string) => subs.find((s) => s.id === id) },
      checkout: {
        sessions: {
          list: async () => ({ data: sessions.filter((s) => s.status === 'open') }),
          expire: async (id: string) => { sessions.find((s) => s.id === id).status = 'expired'; },
          create: async (p: any) => { const s = { id: `cs_${sessions.length}`, status: 'open', ...p }; sessions.push(s); return s; },
        },
      },
    };
    const open = () => createPlusCheckout(stripe, user.id, { mode: 'subscription', metadata: { kind: 'plus' } });
    await Promise.all([open(), open(), open()]);
    expect(customers).toHaveLength(1);
    expect(sessions.filter((s) => s.status === 'open')).toHaveLength(1);

    // Paid, but our webhook has not arrived: Stripe is still asked.
    subs.push({ id: 'sub_1', status: 'active', metadata: { kind: 'plus' }, cancel_at_period_end: false });
    await expect(open()).rejects.toMatchObject({ code: 'ALREADY_PLUS' });
    subs[0].cancel_at_period_end = true;
    await expect(open()).rejects.toMatchObject({ code: 'PLUS_ENDING' });
    subs[0].status = 'canceled';
    await expect(open()).resolves.toBeTruthy();
  });

  it('stops promising invite coins once the monthly cap is reached', async () => {
    const referrer = await newUser(new Date(Date.now() - 30 * DAY));
    const link = () => call(referrer.id, 'POST', '/viral/referral', {});
    expect((await link()).body.canEarn).toBe(true);
    await prisma.threadReward.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({ userId: referrer.id, rewardKey: `referral:referrer:x${i}`, threads: 50 })),
    });
    expect((await link()).body.canEarn).toBe(false);
  });

  it('ends a past-due membership that has no end date', async () => {
    const fan = await newUser();
    const creator = await prisma.creatorProfile.create({ data: { userId: (await newUser()).id } });
    const tier = await prisma.creatorTier.create({ data: { creatorId: creator.id, name: 'SUPPORTER', priceCents: 499, benefits: [] } });
    const { id } = await prisma.fanSubscription.create({ data: { userId: fan.id, creatorId: creator.id, tierId: tier.id, status: 'PAST_DUE', provider: 'STRIPE' } });
    const status = async () => (await prisma.fanSubscription.findUniqueOrThrow({ where: { id } })).status;
    await expireSubscriptions();
    expect(await status()).toBe('PAST_DUE');
    await expireSubscriptions(new Date(Date.now() + 8 * DAY));
    expect(await status()).toBe('CANCELED');
  });
});
