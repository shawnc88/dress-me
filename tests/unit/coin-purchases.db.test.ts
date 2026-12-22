import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Needs a real Postgres: the guarantees here are the unique key, the CHECK
// constraint and row locks. Runs only when PAYMENTS_TEST_DATABASE_URL points
// at a migrated throwaway LOCAL database; CI has none, so it skips there.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

describe.skipIf(!isLocal)('coin purchases (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { creditCoinPurchase, reverseCoinPurchase } = await import('../../server/src/services/coinPurchases');
  const ledger = await import('../../server/src/services/paymentLedger');

  let n = 0;
  const newUser = () => {
    const id = `cp_${Date.now()}_${++n}`;
    return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
  };
  const balance = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).threadBalance;
  let buyer: string;
  let key: string;
  const credit = (over = {}) =>
    creditCoinPurchase({ userId: buyer, threads: 1000, amountCents: 1000, provider: 'STRIPE', paymentKey: key, ...over });
  const T0 = Date.now();
  const reverse = (over = {}) =>
    reverseCoinPurchase({
      reversalId: `refund_${key}`, paymentKey: key, provider: 'STRIPE', kind: 'REFUND', status: 'FINAL',
      occurredAt: new Date(T0), ...over,
    });
  const gift = async (threads: number) => {
    const u = await newUser();
    const creator = await prisma.creatorProfile.create({ data: { userId: u.id } });
    await prisma.$transaction([
      prisma.user.update({ where: { id: buyer }, data: { threadBalance: { decrement: threads } } }),
      prisma.gift.create({ data: { creatorId: creator.id, senderId: buyer, giftType: 'rose', threads } }),
    ]);
    return creator.id;
  };

  beforeEach(async () => {
    buyer = (await newUser()).id;
    key = `pi_${buyer}`;
  });
  afterAll(() => prisma.$disconnect());

  it('credits once under concurrent delivery and refuses a second account', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => credit()));
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(await balance(buyer)).toBe(1000);
    const other = await newUser();
    await expect(credit({ userId: other.id })).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_ALREADY_USED' });
    expect(await balance(other.id)).toBe(0);
  });

  it('leaves no purchase behind when the credit fails', async () => {
    await expect(credit({ userId: 'missing' })).rejects.toThrow();
    expect(await prisma.threadPurchase.count({ where: { paymentKey: key } })).toBe(0);
    expect((await credit()).duplicate).toBe(false);
  });

  it('takes back partial refunds proportionally, cumulatively and once', async () => {
    await credit();
    expect(await reverse({ amountCents: 250 })).toMatchObject({ balanceChange: -250, status: 'partially_refunded' });
    expect((await reverse({ amountCents: 250 })).balanceChange).toBe(0);
    expect((await reverse({ amountCents: 1000, occurredAt: new Date(T0 + 1000) })).balanceChange).toBe(-750);
    expect((await reverse({ amountCents: 250 })).status).toBe('refunded'); // older event, late
    expect(await balance(buyer)).toBe(0);
  });

  it('does not take the same money twice for a refund plus a dispute', async () => {
    await credit();
    await credit({ paymentKey: `${key}_b` });
    await reverse();
    expect((await reverse({ reversalId: `dp_${key}`, kind: 'DISPUTE', status: 'OPEN' })).balanceChange).toBe(0);
    expect(await balance(buyer)).toBe(1000);
  });

  it('stops at zero, records the shortfall and flags the creators who got it', async () => {
    await credit();
    const early = await gift(300);
    const late = await gift(500);
    await prisma.payoutRequest.create({ data: { creatorId: late, amountCents: 1, threads: 1, method: 'wise', handle: 'x' } });
    const dispute = (status: string, s: number) =>
      reverse({ reversalId: `dp_${key}`, kind: 'DISPUTE', status, occurredAt: new Date(T0 + s * 1000) });

    const r = await dispute('OPEN', 1);
    expect(r).toMatchObject({ balanceChange: -200, shortfallThreads: 800, status: 'disputed' });
    expect(r.flaggedCreatorIds.sort()).toEqual([early, late].sort());
    expect(await balance(buyer)).toBe(0);
    expect(await prisma.payoutRequest.findFirst({ where: { creatorId: late } }))
      .toMatchObject({ needsReview: true, reviewAmountCents: 238 });

    // Won: only what was really taken comes back, and the flags clear.
    expect(await dispute('CLEARED', 2)).toMatchObject({ balanceChange: 200, shortfallThreads: 0, status: 'completed' });
    expect((await dispute('OPEN', 1)).status).toBe('completed');
    expect(await balance(buyer)).toBe(200);
    expect(await prisma.payoutRequest.findFirst({ where: { creatorId: late } }))
      .toMatchObject({ needsReview: false, reviewAmountCents: 0 });
    expect(await prisma.payoutReviewFlag.count({ where: { paymentKey: key, status: 'OPEN' } })).toBe(0);
  });

  it('honours a refund that arrives before the purchase, and Apple payments with no amount', async () => {
    expect((await reverse()).found).toBe(false);
    expect((await credit({ amountCents: 0, provider: 'APPLE_IAP' })).balance).toBe(0);
    expect(await reverse({ status: 'CLEARED', occurredAt: new Date(T0 + 1) })).toMatchObject({ balanceChange: 1000 });
  });

  it('refuses a negative balance at the database', async () => {
    await expect(prisma.user.update({ where: { id: buyer }, data: { threadBalance: { decrement: 1 } } })).rejects.toThrow();
  });

  it('binds an Apple purchase to one live account and credits a creator once', async () => {
    const claim = (userId: string) =>
      prisma.$transaction((tx) => ledger.claimAppleTransaction(tx, { originalTransactionId: key, userId }));
    await claim(buyer);
    await claim(buyer);
    const other = (await newUser()).id;
    await expect(claim(other)).rejects.toMatchObject({ code: 'APPLE_PURCHASE_IN_USE' });
    await prisma.user.delete({ where: { id: buyer } });
    await claim(other);

    const creator = await prisma.creatorProfile.create({ data: { userId: other } });
    const earn = () =>
      prisma.$transaction((tx) =>
        ledger.creditCreatorEarning(tx, { sourceKey: key, creatorId: creator.id, provider: 'STRIPE', kind: 'membership', amountCents: 400 }));
    expect((await Promise.all([earn(), earn(), earn()])).filter(Boolean)).toHaveLength(1);
    expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: creator.id } })).totalEarnings).toBe(400);
  });
});
