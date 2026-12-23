import { beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Harness ──────────────────────────────────────────────────────────────
// The money-critical claims here are: a claim EXTENDS an existing Plus (it
// must never reset a paid period), the multi-month drop clock is idempotent
// under a repeated sweep, and the seat price ladder is arithmetic, not vibes.
// Prisma, sockets, push and the drop ledger are stubbed; the grant logic is
// the real module.

const h = vi.hoisted(() => ({
  grantPlusDrop: vi.fn(),
  invalidatePlus: vi.fn(),
  createNotification: vi.fn(),
  db: {
    grant: null as any,
    subscription: null as any,
    user: { id: 'fan_1', displayName: 'Jonah', username: 'jonah', avatarUrl: null },
  },
  grantUpdate: vi.fn(),
  subUpdate: vi.fn(),
  subCreate: vi.fn(),
  convoFindUnique: vi.fn(async () => null),
  convoCreate: vi.fn(async () => ({ id: 'conv_1' })),
  dmCreate: vi.fn(async () => ({ id: 'dm_1' })),
}));

vi.mock('../../src/utils/prisma', () => {
  const client: any = {
    plusGrant: {
      findUnique: vi.fn(async () => h.db.grant),
      findFirst: vi.fn(async () => null),
      // Where-aware enough to keep the sweep's three queries apart: the
      // expiry pass must not see a CLAIMED grant.
      findMany: vi.fn(async ({ where }: any = {}) => {
        if (!h.db.grant) return [];
        if (where?.status && where.status !== h.db.grant.status) return [];
        return [h.db.grant];
      }),
      create: vi.fn(async ({ data }: any) => ({ ...data, id: 'grant_new', createdAt: new Date() })),
      update: h.grantUpdate,
      updateMany: vi.fn(async (args: any) => {
        await h.grantUpdate(args);
        return { count: 1 };
      }),
    },
    fanSubGrant: {
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ ...data, id: 'seat_new' })),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    fanSubscription: { findUnique: vi.fn(async () => null) },
    subscription: {
      findUnique: vi.fn(async () => h.db.subscription),
      findMany: vi.fn(async () => []),
      update: h.subUpdate,
      create: h.subCreate,
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    user: { findUnique: vi.fn(async () => h.db.user), update: vi.fn() },
    creatorProfile: { findUnique: vi.fn(async () => null), update: vi.fn() },
    conversation: { findUnique: h.convoFindUnique, create: h.convoCreate, update: vi.fn(async () => ({ id: 'conv_1' })) },
    directMessage: { create: h.dmCreate },
    threadDrop: { create: vi.fn() },
    ageCheck: { findMany: vi.fn(async () => []) },
    gift: { aggregate: vi.fn(async () => ({ _sum: { threads: 0 } })), findMany: vi.fn(async () => []) },
    chatPin: { count: vi.fn(async () => 0) },
    replayView: { count: vi.fn(async () => 0) },
  };
  client.$executeRaw = vi.fn(async () => 0); // advisory locks
  client.$transaction = async (fn: any) => fn(client);
  return { prisma: client };
});

vi.mock('../../src/index', () => ({ io: { to: () => ({ emit: vi.fn() }) } }));

vi.mock('../../src/services/notifications', () => ({
  createNotification: h.createNotification,
  notifyGiftReceived: vi.fn(),
}));

vi.mock('../../src/services/plus', async () => {
  const actual = await vi.importActual<any>('../../src/services/plus');
  return {
    ...actual,
    grantPlusDrop: h.grantPlusDrop,
    invalidatePlus: h.invalidatePlus,
  };
});

import {
  claimPlusGrant,
  generateClaimCode,
  runPlusGrantSweep,
  seatGiftPriceCents,
  PLUS_GIFT_PRICE_CENTS,
} from '../../src/services/plusGifts';

const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30 * DAY;

beforeEach(() => {
  vi.clearAllMocks();
  h.db.grant = null;
  h.db.subscription = null;
  h.grantPlusDrop.mockResolvedValue({ granted: true, duplicate: false, threads: 500, balance: 500 });
  h.grantUpdate.mockImplementation(async ({ data }: any) => ({ ...h.db.grant, ...data }));
  h.subUpdate.mockImplementation(async ({ data }: any) => ({ ...h.db.subscription, ...data }));
  h.subCreate.mockImplementation(async ({ data }: any) => data);
  h.createNotification.mockResolvedValue({ id: 'n1' });
});

function pendingGrant(over: Record<string, any> = {}) {
  return {
    id: 'grant_1',
    granterId: 'marcus',
    recipientUserId: 'fan_1',
    claimCode: 'ABCDEFGHJK',
    months: 3,
    monthsRemaining: 3,
    provider: 'STRIPE',
    status: 'PENDING',
    message: 'enjoy',
    hideGranter: false,
    stripeSessionId: 'cs_1',
    claimedAt: null,
    nextDropAt: null,
    expiresAt: new Date(Date.now() + 80 * DAY),
    createdAt: new Date(),
    ...over,
  };
}

// ─── Claiming must EXTEND, never reset ────────────────────────────────────

describe('claimPlusGrant', () => {
  it('stacks months onto an existing live Plus period instead of resetting it', async () => {
    const existingEnd = new Date(Date.now() + 20 * DAY);
    h.db.grant = pendingGrant({ months: 3, monthsRemaining: 3 });
    h.db.subscription = {
      id: 'sub_1',
      userId: 'fan_1',
      tier: 'PLUS',
      status: 'ACTIVE',
      currentPeriodEnd: existingEnd,
      cancelAtPeriodEnd: false,
      provider: 'STRIPE',
      providerSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      source: 'SELF',
      lastDropAt: new Date(),
      createdAt: new Date(),
    };

    const result = await claimPlusGrant('ABCDEFGHJK', 'fan_1');

    expect(result.extended).toBe(true);
    // 3 gifted months are added ON TOP of the 20 days already paid for.
    const until = new Date(result.until).getTime();
    expect(until).toBeGreaterThan(existingEnd.getTime() + 2.9 * MONTH);
    expect(until).toBeLessThan(existingEnd.getTime() + 3.1 * MONTH);

    // An existing Stripe row keeps its provider; only the gift fields change.
    const subArgs = h.subUpdate.mock.calls[0][0];
    expect(subArgs.data.source).toBe('GIFT');
    expect(subArgs.data.grantedById).toBe('marcus');
    expect(subArgs.data.provider).toBeUndefined();
  });

  it('starts from now for a user with no Plus, and provisions a GRANT row', async () => {
    h.db.grant = pendingGrant({ months: 1, monthsRemaining: 1 });
    h.db.subscription = null;

    const result = await claimPlusGrant('ABCDEFGHJK', 'fan_1');

    expect(result.extended).toBe(false);
    const until = new Date(result.until).getTime();
    expect(until).toBeGreaterThan(Date.now() + MONTH - DAY);
    expect(until).toBeLessThan(Date.now() + MONTH + DAY);

    const created = h.subCreate.mock.calls[0][0].data;
    expect(created.provider).toBe('GRANT');
    expect(created.tier).toBe('PLUS');
    expect(created.source).toBe('GIFT');
    expect(created.cancelAtPeriodEnd).toBe(true);
  });

  it('grants the first drop immediately and arms the clock for month 2', async () => {
    h.db.grant = pendingGrant({ months: 3, monthsRemaining: 3 });

    await claimPlusGrant('ABCDEFGHJK', 'fan_1');

    expect(h.grantPlusDrop).toHaveBeenCalledWith('fan_1', 'grant:ABCDEFGHJK:1', 'plus_grant');
    const update = h.grantUpdate.mock.calls[0][0].data;
    expect(update.status).toBe('CLAIMED');
    expect(update.monthsRemaining).toBe(2);
    expect(update.nextDropAt).toBeInstanceOf(Date);
  });

  it('leaves no drop clock on a single-month gift', async () => {
    h.db.grant = pendingGrant({ months: 1, monthsRemaining: 1 });
    await claimPlusGrant('ABCDEFGHJK', 'fan_1');
    const update = h.grantUpdate.mock.calls[0][0].data;
    expect(update.monthsRemaining).toBe(0);
    expect(update.nextDropAt).toBeNull();
  });

  it('records the claimer on an untargeted (shared-code) gift', async () => {
    h.db.grant = pendingGrant({ recipientUserId: null });
    await claimPlusGrant('ABCDEFGHJK', 'fan_9');
    expect(h.grantUpdate.mock.calls[0][0].data.recipientUserId).toBe('fan_9');
  });

  it('refuses a gift addressed to someone else', async () => {
    h.db.grant = pendingGrant({ recipientUserId: 'other_user' });
    await expect(claimPlusGrant('ABCDEFGHJK', 'fan_1')).rejects.toMatchObject({
      code: 'NOT_YOUR_GIFT',
      statusCode: 403,
    });
  });

  it('refuses a second unwrap', async () => {
    h.db.grant = pendingGrant({ status: 'CLAIMED' });
    await expect(claimPlusGrant('ABCDEFGHJK', 'fan_1')).rejects.toMatchObject({
      code: 'ALREADY_CLAIMED',
    });
  });

  it('refuses an expired code', async () => {
    h.db.grant = pendingGrant({ expiresAt: new Date(Date.now() - DAY) });
    await expect(claimPlusGrant('ABCDEFGHJK', 'fan_1')).rejects.toMatchObject({
      code: 'GRANT_EXPIRED',
    });
  });
});

// ─── The drop clock: a double drop is real money ──────────────────────────

describe('runPlusGrantSweep — grant drops', () => {
  it('uses a periodKey derived from the month index, so a repeat sweep is a no-op', async () => {
    const scheduled = new Date(Date.now() - DAY);
    h.db.grant = {
      ...pendingGrant({
        status: 'CLAIMED',
        months: 3,
        monthsRemaining: 2,
        nextDropAt: scheduled,
      }),
    };

    const first = await runPlusGrantSweep(null);
    expect(h.grantPlusDrop).toHaveBeenCalledWith('fan_1', 'grant:ABCDEFGHJK:2', 'plus_grant');
    expect(first.grantDrops).toBe(1);

    // Same row again (the sweep crashed before its update, or ran twice):
    // the SAME periodKey, so ThreadDrop's unique index mints nothing.
    h.grantPlusDrop.mockResolvedValueOnce({ granted: false, duplicate: true, threads: 0, balance: 500 });
    const second = await runPlusGrantSweep(null);
    expect(h.grantPlusDrop).toHaveBeenLastCalledWith('fan_1', 'grant:ABCDEFGHJK:2', 'plus_grant');
    expect(second.grantDrops).toBe(0);
  });

  it('advances the clock from the SCHEDULED time, not from now, and closes it out', async () => {
    const scheduled = new Date(Date.now() - 3 * DAY);
    h.db.grant = pendingGrant({
      status: 'CLAIMED',
      months: 3,
      monthsRemaining: 2,
      nextDropAt: scheduled,
    });

    await runPlusGrantSweep(null);
    const data = h.grantUpdate.mock.calls[0][0].data;
    expect(data.monthsRemaining).toBe(1);
    expect(data.nextDropAt.getTime()).toBe(scheduled.getTime() + MONTH);

    // Last month: the clock is retired rather than left pointing at a date.
    vi.clearAllMocks();
    h.grantPlusDrop.mockResolvedValue({ granted: true, duplicate: false, threads: 500, balance: 500 });
    h.grantUpdate.mockImplementation(async ({ data }: any) => data);
    h.db.grant = pendingGrant({
      status: 'CLAIMED',
      months: 3,
      monthsRemaining: 1,
      nextDropAt: scheduled,
    });
    await runPlusGrantSweep(null);
    expect(h.grantPlusDrop).toHaveBeenCalledWith('fan_1', 'grant:ABCDEFGHJK:3', 'plus_grant');
    expect(h.grantUpdate.mock.calls[0][0].data.nextDropAt).toBeNull();
  });
});

// ─── Prices ───────────────────────────────────────────────────────────────

describe('gift pricing', () => {
  it('prices gifted Plus at the designer’s three points', () => {
    expect(PLUS_GIFT_PRICE_CENTS[1]).toBe(799);
    expect(PLUS_GIFT_PRICE_CENTS[3]).toBe(2199);
    expect(PLUS_GIFT_PRICE_CENTS[12]).toBe(7999);
  });

  it('applies the seat duration ladder: full / −8% / −17%', () => {
    // Supporter $4.99
    expect(seatGiftPriceCents(499, 1)).toBe(499);
    expect(seatGiftPriceCents(499, 3)).toBe(1377); // 499 × 3 × 0.92
    expect(seatGiftPriceCents(499, 12)).toBe(4970); // 499 × 12 × 0.83
    // VIP $19.99
    expect(seatGiftPriceCents(1999, 1)).toBe(1999);
    expect(seatGiftPriceCents(1999, 3)).toBe(5517);
    expect(seatGiftPriceCents(1999, 12)).toBe(19910);
    // Inner Circle $39.99
    expect(seatGiftPriceCents(3999, 3)).toBe(11037);
  });

  it('never charges more for a longer gift than for the months bought singly', () => {
    for (const price of [499, 999, 1999, 3999]) {
      expect(seatGiftPriceCents(price, 3)).toBeLessThan(price * 3);
      expect(seatGiftPriceCents(price, 12)).toBeLessThan(price * 12);
    }
  });

  it('rejects a duration that is not on the ladder', () => {
    expect(() => seatGiftPriceCents(499, 6)).toThrow();
  });
});

describe('claim codes', () => {
  it('is 10 characters with no 0/O/1/I/L/U to misread', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateClaimCode();
      expect(code).toHaveLength(10);
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTWXYZ23456789]{10}$/);
    }
  });
});
