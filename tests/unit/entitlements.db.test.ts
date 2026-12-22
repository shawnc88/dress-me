import crypto from 'crypto';
import type { AddressInfo } from 'net';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Memberships, Plus and gifts against a real Postgres: the guarantees are
// unique keys and locks. Runs only when PAYMENTS_TEST_DATABASE_URL points at a
// migrated throwaway LOCAL database; see coin-purchases.db.test.ts.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) {
  process.env.DATABASE_URL = url;
  process.env.STRIPE_SECRET_KEY = 'sk_test_unit';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_first,whsec_second';
}
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('entitlements (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { env } = await import('../../server/src/config/env');
  const { creatorNetCents } = await import('../../server/src/utils/revenue');
  const { recordStripeEvent, handleStripeWebhook } = await import('../../server/src/services/stripeEvents');
  const apple = await import('../../server/src/services/appleEvents');
  const { claimPlusGrant, createPlusGrant, createFanSubGrant } = await import('../../server/src/services/plusGifts');
  const { fanSubscriptionRouter } = await import('../../server/src/routes/fanSubscriptions');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const express = (await import('../../server/node_modules/express')).default;
  const Stripe = (await import('../../server/node_modules/stripe')).default;
  const jwt = (await import('../../server/node_modules/jsonwebtoken')).default;

  const DAY = 86_400_000;
  let n = 0;
  const uid = (p: string) => `${p}_${Date.now()}_${++n}`;
  const newUser = () => {
    const id = uid('ent');
    return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
  };
  const newCreator = async () => {
    const c = await prisma.creatorProfile.create({ data: { userId: (await newUser()).id } });
    const tier = (name: any, priceCents: number) =>
      prisma.creatorTier.create({ data: { creatorId: c.id, name, priceCents, benefits: [] } });
    return { id: c.id, supporter: await tier('SUPPORTER', 499), vip: await tier('VIP', 1999) };
  };
  const earnings = async (id: string) => (await prisma.creatorProfile.findUniqueOrThrow({ where: { id } })).totalEarnings;
  const balance = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).threadBalance;
  const member = (creatorId = creator.id, userId = fan) =>
    prisma.fanSubscription.findUnique({ where: { userId_creatorId: { userId, creatorId } } });
  const plusRow = (userId = fan) => prisma.subscription.findUnique({ where: { userId } });

  let fan: string;
  let creator: Awaited<ReturnType<typeof newCreator>>;
  let subId: string;
  beforeEach(async () => {
    fan = (await newUser()).id;
    creator = await newCreator();
    subId = uid('sub');
  });
  afterAll(() => prisma.$disconnect());

  // ── Stripe ──
  const secs = (ms: number) => Math.floor(ms / 1000);
  const send = (type: string, object: any, created = Date.now(), stripe: any = null) =>
    recordStripeEvent({ id: uid('evt'), type, livemode: true, created: secs(created), data: { object } } as any, stripe);
  const meta = () => ({ type: 'fan_subscription', userId: fan, creatorId: creator.id, tierId: creator.supporter.id });
  const invoice = (over: any = {}, basil = false, metadata: any = meta()) => {
    const pi = over.pi ?? uid('pi');
    const shape = basil
      ? { parent: { subscription_details: { subscription: subId, metadata } }, payments: { data: [{ status: 'paid', payment: { payment_intent: pi } }] } }
      : { subscription: subId, subscription_details: { metadata }, payment_intent: pi };
    return {
      id: uid('in'), amount_paid: 499, amount_due: 499, customer: 'cus_1', pi, ...shape,
      lines: { data: [{ period: { start: secs(Date.now()), end: secs(over.end ?? Date.now() + 30 * DAY) } }] },
      ...over,
    };
  };
  const subscription = (over: any = {}, basil = false) => ({
    id: subId, status: 'active', customer: 'cus_1', cancel_at_period_end: false, metadata: meta(),
    ...(basil ? {} : { current_period_end: secs(Date.now() + 30 * DAY) }),
    items: { data: [{ price: { id: 'price_x' }, ...(basil ? { current_period_end: secs(Date.now() + 30 * DAY) } : {}) }] },
    ...over,
  });

  for (const basil of [false, true]) {
    it(`credits each membership invoice once, in any order (${basil ? 'basil' : 'classic'} payloads)`, async () => {
      const first = invoice({}, basil);
      await Promise.all([
        send('invoice.paid', first), send('invoice.paid', first),
        send('customer.subscription.created', subscription({}, basil)),
        send('customer.subscription.updated', subscription({}, basil)),
      ]);
      const net = creatorNetCents(499, 'STRIPE');
      expect(await earnings(creator.id)).toBe(net);
      const row = await member();
      expect(row).toMatchObject({ status: 'ACTIVE', tierId: creator.supporter.id, lastPaymentKey: first.pi });
      expect(row!.currentPeriodEnd!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);

      const renewal = invoice({ end: Date.now() + 60 * DAY }, basil);
      await send('invoice.paid', renewal);
      await send('invoice.paid', first); // late repeat
      await send('invoice.payment_failed', renewal); // the failed first try, arriving late
      expect(await earnings(creator.id)).toBe(net * 2);
      expect(await member()).toMatchObject({ status: 'ACTIVE', lastPaymentKey: renewal.pi });
    });
  }

  it('does not revive a deleted subscription, and keeps one in use when another ends', async () => {
    const inv = invoice();
    await send('invoice.paid', inv);
    await send('customer.subscription.updated', subscription({ id: 'sub_other', status: 'canceled' }));
    expect((await member())!.status).toBe('ACTIVE');
    await send('customer.subscription.deleted', subscription());
    await send('invoice.paid', inv);
    expect((await member())!.status).toBe('CANCELED');
  });

  it('membership refunds: partial flags a share, full ends access, a won dispute restores it', async () => {
    const inv = invoice();
    await send('invoice.paid', inv);
    const net = creatorNetCents(499, 'STRIPE');
    const flag = () => prisma.payoutReviewFlag.findUnique({
      where: { creatorId_paymentKey: { creatorId: creator.id, paymentKey: inv.pi } },
    });
    const charge = { id: uid('ch'), payment_intent: inv.pi, amount: 499 };
    await send('charge.refunded', { ...charge, amount_refunded: 100 });
    expect((await member())!.status).toBe('ACTIVE');
    expect((await flag())!.amountCents).toBe(Math.round((net * 100) / 499));

    const dispute = { id: uid('dp'), payment_intent: inv.pi, charge: charge.id, amount: 399, status: 'needs_response' };
    const stripe = { charges: { retrieve: async () => charge } };
    await send('charge.dispute.created', dispute, Date.now(), stripe);
    expect(await member()).toMatchObject({ status: 'CANCELED' });
    await send('customer.subscription.updated', subscription());
    expect((await member())!.status).toBe('CANCELED');
    expect(await earnings(creator.id)).toBe(net); // never clawed back silently
    await send('charge.dispute.closed', { ...dispute, status: 'won' }, Date.now() + 5000, stripe);
    expect(await member()).toMatchObject({ status: 'ACTIVE', revokedAt: null });
    expect((await flag())!.amountCents).toBe(Math.round((net * 100) / 499));
  });

  it('acts on the subscription as it is now, and looks up the payment a basil invoice omits', async () => {
    const { payments, ...bare } = invoice({}, true) as any;
    const stripe = {
      subscriptions: { retrieve: async () => subscription({ status: 'canceled' }) },
      invoices: { retrieve: async () => ({ payments }) },
    };
    await send('invoice.paid', bare, Date.now(), stripe);
    expect(await member()).toMatchObject({ status: 'ACTIVE', lastPaymentKey: bare.pi });
    await send('customer.subscription.updated', subscription(), Date.now(), stripe);
    expect((await member())!.status).toBe('CANCELED');
  });

  it('applies a refund that arrives before the payment it refunds', async () => {
    const inv = invoice();
    await send('charge.refunded', { id: uid('ch'), payment_intent: inv.pi, amount: 499, amount_refunded: 499 });
    await send('invoice.paid', inv);
    expect((await member())!.status).toBe('CANCELED');
  });

  it('Plus: one drop per invoice, taken back in proportion, never below zero', async () => {
    const plusMeta = { kind: 'plus', userId: fan, interval: 'month' };
    const inv = invoice({ amount_paid: 800 }, true, plusMeta);
    await Promise.all([send('invoice.paid', inv), send('invoice.paid', inv)]);
    expect(await balance(fan)).toBe(500);
    expect(await plusRow()).toMatchObject({ status: 'ACTIVE', lastPaymentKey: inv.pi, source: 'SELF' });

    const charge = { id: uid('ch'), payment_intent: inv.pi, amount: 800 };
    await send('charge.refunded', { ...charge, amount_refunded: 200 });
    await send('charge.refunded', { ...charge, amount_refunded: 200 });
    expect(await balance(fan)).toBe(375);
    expect((await plusRow())!.status).toBe('ACTIVE');
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 100 } });
    await send('charge.refunded', { ...charge, amount_refunded: 800 }, Date.now() + 2000);
    expect(await balance(fan)).toBe(0);
    expect((await plusRow())!.status).toBe('CANCELED');
    const row = await prisma.threadDrop.findUnique({
      where: { userId_periodKey: { userId: fan, periodKey: `reversal:${inv.pi}` } },
    });
    expect(row).toMatchObject({ threads: -500, shortfallThreads: 275 });
  });

  it('webhook: any configured secret works, a failure is 5xx and unlogged, a retry then succeeds', async () => {
    const app = express();
    app.use('/hook', express.raw({ type: 'application/json' }), (req: any, res: any) => handleStripeWebhook(req, res));
    const server = app.listen(0);
    try {
      const key = uid('pi');
      const event = {
        id: uid('evt'), object: 'event', type: 'checkout.session.completed', livemode: false, created: secs(Date.now()),
        data: { object: { id: uid('cs'), mode: 'payment', payment_status: 'paid', payment_intent: key, amount_total: 499, metadata: { userId: fan, threads: '500' } } },
      };
      const post = async (secret: string) => {
        const body = JSON.stringify(event);
        const header = new Stripe('sk_test_unit').webhooks.generateTestHeaderString({ payload: body, secret });
        const { port } = server.address() as AddressInfo;
        return (await fetch(`http://127.0.0.1:${port}/hook`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body,
        })).status;
      };
      const logged = () => prisma.webhookEventLog.count({ where: { id: event.id } });
      expect(await post('whsec_wrong')).toBe(400);

      const spy = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('db down'));
      expect(await post('whsec_second')).toBe(500);
      spy.mockRestore();
      expect(await logged()).toBe(0);
      expect(await post('whsec_second')).toBe(200);
      expect(await post('whsec_first')).toBe(200);
      expect(await logged()).toBe(1);
      expect(await balance(fan)).toBe(500);

      const was = env.NODE_ENV;
      (env as any).NODE_ENV = 'production';
      event.id = uid('evt');
      expect(await post('whsec_first')).toBe(400);
      (env as any).NODE_ENV = was;
    } finally {
      server.close();
    }
  });

  // ── Gifts ──
  it('a gift code is claimed once under concurrency, by one account', async () => {
    const buyer = (await newUser()).id;
    const others = await Promise.all([newUser(), newUser(), newUser()]);
    const grant = await createPlusGrant({ granterId: buyer, months: 3, provider: 'APPLE_IAP', paymentRef: `apple_${uid('t')}` });
    const tries = await Promise.allSettled([fan, fan, ...others.map((o) => o.id)].map((id) => claimPlusGrant(grant.claimCode, id)));
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    const drops = await prisma.threadDrop.aggregate({ where: { paymentKey: grant.paymentKey }, _sum: { threads: true } });
    expect(drops._sum.threads).toBe(500);
    await expect(createPlusGrant({ granterId: fan, months: 3, provider: 'APPLE_IAP', paymentRef: grant.stripeSessionId }))
      .rejects.toMatchObject({ code: 'PAYMENT_ALREADY_USED' });
  });

  it('a refunded gift code ends the Plus it gave; a refunded seat ends and flags the creator', async () => {
    const buyer = (await newUser()).id;
    const pi = uid('pi');
    const grant = await createPlusGrant({ granterId: buyer, months: 1, provider: 'STRIPE', paymentRef: uid('cs'), paymentKey: pi, amountCents: 799 });
    await claimPlusGrant(grant.claimCode, fan);
    const charge = { id: uid('ch'), payment_intent: pi, amount: 799, amount_refunded: 799 };
    await send('charge.refunded', charge);
    await send('charge.refunded', charge);
    expect(await plusRow()).toMatchObject({ status: 'CANCELED' });
    expect(await balance(fan)).toBe(0);
    await expect(claimPlusGrant(grant.claimCode, buyer)).rejects.toMatchObject({ code: 'GRANT_EXPIRED' });

    const seatPi = uid('pi');
    const input = {
      granterId: buyer, recipientUserId: fan, creatorId: creator.id, tierName: 'SUPPORTER' as const, months: 1,
      grossCents: 499, provider: 'STRIPE' as const, paymentRef: uid('cs'), paymentKey: seatPi,
    };
    const seats = await Promise.all([createFanSubGrant(input), createFanSubGrant(input)]);
    expect(seats[0].id).toBe(seats[1].id);
    expect(await earnings(creator.id)).toBe(creatorNetCents(499, 'STRIPE'));
    await send('charge.refunded', { id: uid('ch'), payment_intent: seatPi, amount: 499, amount_refunded: 499 });
    expect((await prisma.fanSubGrant.findUniqueOrThrow({ where: { id: seats[0].id } })).status).toBe('REFUNDED');
    expect(await prisma.payoutReviewFlag.count({ where: { creatorId: creator.id, status: 'OPEN' } })).toBe(1);
  });

  // ── Apple ──
  const txn = (over: any = {}) => ({
    transactionId: uid('t'), originalTransactionId: over.orig ?? uid('o'), productId: 'bwm2_supporter_monthly',
    bundleId: env.IOS_BUNDLE_ID, environment: 'Production', type: 'Auto-Renewable Subscription', quantity: 1,
    purchaseDate: Date.now(), expiresDate: Date.now() + 30 * DAY, ...over,
  });
  const note = (notificationType: string, transaction: any, over: any = {}) =>
    apple.handleAppleNotification({ notificationType, notificationUUID: uid('u'), signedDate: Date.now(), transaction, ...over } as any);
  const prepare = async (userId = fan, c = creator) => {
    const appleAccountToken = crypto.randomUUID();
    await prisma.fanSubscription.create({
      data: { userId, creatorId: c.id, tierId: c.supporter.id, status: 'INCOMPLETE', provider: 'APPLE_IAP', appleAccountToken },
    });
    return appleAccountToken;
  };

  it('Apple: purchase sync and notification agree, one credit per transaction, one account per lineage', async () => {
    const t = txn({ appAccountToken: await prepare() });
    await Promise.all([apple.restoreAppleTransaction(t, fan), note('SUBSCRIBED', t), note('SUBSCRIBED', t)]);
    const net = creatorNetCents(499, 'APPLE_IAP');
    expect(await earnings(creator.id)).toBe(net);
    expect((await member())!.status).toBe('ACTIVE');

    const renewal = txn({ orig: t.originalTransactionId, expiresDate: Date.now() + 60 * DAY });
    await note('DID_RENEW', renewal);
    await note('EXPIRED', t); // late event about the first period
    expect(await earnings(creator.id)).toBe(net * 2);
    expect(await member()).toMatchObject({ status: 'ACTIVE' });

    const thief = (await newUser()).id;
    await expect(apple.restoreAppleTransaction(renewal, thief)).rejects.toMatchObject({ code: 'APPLE_PURCHASE_IN_USE' });

    // Deleted account, new account, same Apple ID: the claim passes on.
    await prisma.user.delete({ where: { id: fan } });
    expect(await apple.restoreAppleTransaction(renewal, thief)).toBe(creator.id);
    expect((await member(creator.id, thief))!.status).toBe('ACTIVE');
  });

  it('Apple: refuses expired, undated and unmatched restores', async () => {
    await expect(apple.restoreAppleTransaction(txn({ expiresDate: Date.now() - 1 }), fan)).rejects.toMatchObject({ code: 'APPLE_EXPIRED' });
    await expect(apple.restoreAppleTransaction(txn({ expiresDate: undefined }), fan)).rejects.toMatchObject({ code: 'APPLE_EXPIRED' });
    await expect(apple.restoreAppleTransaction(txn(), fan)).rejects.toMatchObject({ code: 'CREATOR_UNRESOLVED' });
    expect(await note('SUBSCRIBED', txn({ appAccountToken: `${fan}:${creator.id}` }))).toBe('ignored');
    expect(await member()).toBeNull();
  });

  it('Apple: refunds end a membership even against an older receipt, and can be undone', async () => {
    const t = txn({ appAccountToken: await prepare() });
    await note('SUBSCRIBED', t);
    await note('REFUND', t);
    await note('REFUND', t);
    expect((await member())!.status).toBe('CANCELED');
    await apple.restoreAppleTransaction(t, fan);
    expect((await member())!.status).toBe('CANCELED');
    expect(await prisma.payoutReviewFlag.count({ where: { creatorId: creator.id, status: 'OPEN' } })).toBe(1);
    await note('REFUND_REVERSED', t, { signedDate: Date.now() + 1000 });
    expect((await member())!.status).toBe('ACTIVE');
    expect(await prisma.payoutReviewFlag.count({ where: { creatorId: creator.id, status: 'OPEN' } })).toBe(0);
  });

  it('Apple Plus: restore activates without minting, the notification mints once, a revoke takes it back', async () => {
    const t = txn({ productId: 'bwm_plus_monthly' });
    expect(await apple.restoreAppleTransaction(t, fan)).toBe('plus');
    expect((await plusRow())!.status).toBe('ACTIVE');
    expect(await balance(fan)).toBe(0);
    await Promise.all([note('SUBSCRIBED', t), note('SUBSCRIBED', t)]);
    expect(await balance(fan)).toBe(500);
    await note('REVOKE', t);
    expect(await balance(fan)).toBe(0);
    expect((await plusRow())!.status).toBe('CANCELED');
  });

  it('Apple sandbox in production: named accounts only, and it earns creators nothing', async () => {
    const was = env.NODE_ENV;
    (env as any).NODE_ENV = 'production';
    try {
      const t = txn({ environment: 'Sandbox', appAccountToken: await prepare() });
      expect(await note('SUBSCRIBED', t)).toBe('ignored');
      await expect(apple.restoreAppleTransaction(t, fan)).rejects.toMatchObject({ code: 'APPLE_SANDBOX_REFUSED' });
      env.APPLE_SANDBOX_USERNAMES.push(fan);
      expect(await apple.restoreAppleTransaction(t, fan)).toBe(creator.id);
      expect((await member())!.status).toBe('ACTIVE');
      expect(await earnings(creator.id)).toBe(0);
    } finally {
      (env as any).NODE_ENV = was;
    }
  });

  // ── Routes ──
  it('routes: restore needs a signed string, and no plan moves before the provider confirms', async () => {
    const app = express();
    app.use(express.json());
    app.use('/', fanSubscriptionRouter);
    app.use(errorHandler);
    const server = app.listen(0);
    try {
      const token = jwt.sign({ userId: fan, role: 'VIEWER' }, env.JWT_SECRET);
      const post = async (path: string, body: any) => {
        const { port } = server.address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() as any };
      };
      const t = txn({ appAccountToken: await prepare() });
      const fake = `${Buffer.from('{"alg":"ES256","x5c":[]}').toString('base64url')}.${Buffer.from(JSON.stringify(t)).toString('base64url')}.AA`;
      for (const signedTransaction of [t, JSON.stringify(t), fake]) {
        expect((await post('/restore', { signedTransactions: [{ signedTransaction, creatorId: creator.id }] })).status).toBe(400);
      }
      expect((await member())!.status).toBe('INCOMPLETE');
      expect((await post('/webhook/apple', { signedPayload: fake })).status).toBe(400);

      await apple.restoreAppleTransaction(t, fan);
      const vip = { creatorId: creator.id, tierId: creator.vip.id, newTierId: creator.vip.id };
      expect((await post('/upgrade', vip)).status).toBe(400);
      expect((await post('/prepare-iap', { ...vip, appAccountToken: crypto.randomUUID() })).status).toBe(201);
      const other = await newCreator();
      expect((await post('/switch-creator', { creatorId: other.id, tierName: 'VIP' })).status).toBe(400);
      expect((await member())!.tierId).toBe(creator.supporter.id);

      // After a same-tier switch, a restore follows the new creator.
      expect((await post('/switch-creator', { creatorId: other.id })).status).toBe(200);
      expect(await apple.restoreAppleTransaction(t, fan)).toBe(other.id);
      expect(await member()).toBeNull();
    } finally {
      server.close();
    }
  });
});
