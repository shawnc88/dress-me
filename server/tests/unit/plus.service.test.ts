import { describe, expect, it, vi, beforeEach } from 'vitest';

// ─── Mocks ────────────────────────────────────────────────────────────────
// No DB, no sockets, no push. The drop ledger is mocked so we can prove the
// unique-constraint path mints nothing on a webhook retry.

const h = vi.hoisted(() => ({
  threadDropCreate: vi.fn(),
  userUpdate: vi.fn(),
  userFindUnique: vi.fn(),
  subscriptionUpdateMany: vi.fn(),
  emit: vi.fn(),
  createNotification: vi.fn(),
}));

vi.mock('../../src/utils/prisma', () => ({
  prisma: {
    threadDrop: { create: h.threadDropCreate },
    user: { update: h.userUpdate, findUnique: h.userFindUnique },
    subscription: { updateMany: h.subscriptionUpdateMany, findUnique: vi.fn() },
    gift: { aggregate: vi.fn(), findMany: vi.fn() },
    // grantPlusDrop runs inside a transaction; the stub hands the same client
    // back so the writes above are observable.
    $transaction: async (fn: any) =>
      fn({
        threadDrop: { create: h.threadDropCreate },
        user: { update: h.userUpdate },
        subscription: { updateMany: h.subscriptionUpdateMany },
      }),
  },
}));

vi.mock('../../src/index', () => ({
  io: { to: () => ({ emit: h.emit }) },
}));

vi.mock('../../src/services/notifications', () => ({
  createNotification: h.createNotification,
}));

import {
  PLUS_DROP_THREADS,
  applePlusDropPeriodKey,
  doubleImpactLabel,
  getDoubleImpactWindow,
  grantPlusDrop,
  plusIsLive,
  stripeDropPeriodKey,
} from '../../src/services/plus';

beforeEach(() => {
  vi.clearAllMocks();
  h.userUpdate.mockResolvedValue({ threadBalance: 1_240 });
  h.userFindUnique.mockResolvedValue({ threadBalance: 740 });
  h.subscriptionUpdateMany.mockResolvedValue({ count: 1 });
  h.createNotification.mockResolvedValue({ id: 'n1' });
});

// ─── The drop ledger: a double drop is real money ─────────────────────────

describe('grantPlusDrop idempotency', () => {
  it('credits exactly PLUS_DROP_THREADS the first time', async () => {
    h.threadDropCreate.mockResolvedValue({ id: 'drop1' });

    const result = await grantPlusDrop('user_1', 'stripe:2026-11-14');

    expect(result).toMatchObject({ granted: true, duplicate: false, threads: PLUS_DROP_THREADS, balance: 1_240 });
    expect(h.threadDropCreate).toHaveBeenCalledWith({
      data: { userId: 'user_1', threads: PLUS_DROP_THREADS, reason: 'plus_monthly', periodKey: 'stripe:2026-11-14' },
    });
    expect(h.userUpdate).toHaveBeenCalledWith({
      where: { id: 'user_1' },
      data: { threadBalance: { increment: PLUS_DROP_THREADS } },
      select: { threadBalance: true },
    });
    expect(h.emit).toHaveBeenCalledWith('plus:drop', {
      threads: PLUS_DROP_THREADS,
      balance: 1_240,
      periodKey: 'stripe:2026-11-14',
    });
    expect(h.createNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'PLUS_DROP' }));
  });

  it('mints NOTHING when the same periodKey is replayed (webhook retry)', async () => {
    h.threadDropCreate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

    const result = await grantPlusDrop('user_1', 'stripe:2026-11-14');

    expect(result).toMatchObject({ granted: false, duplicate: true, threads: 0, balance: 740 });
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('builds a stable periodKey per provider + billing period', () => {
    // 2026-11-14T00:00:00Z
    expect(stripeDropPeriodKey(1794614400)).toBe('stripe:2026-11-14');
    expect(applePlusDropPeriodKey('200001', 1794614400000)).toBe('apple:200001:1794614400000');
  });
});

// ─── Entitlement window ───────────────────────────────────────────────────

describe('plusIsLive', () => {
  const now = new Date('2026-11-14T12:00:00Z');

  it('honours ACTIVE inside the period', () => {
    expect(plusIsLive({ tier: 'PLUS', status: 'ACTIVE', currentPeriodEnd: new Date('2026-12-01T00:00:00Z') }, now)).toBe(true);
  });

  it('keeps PAST_DUE alive inside the 3-day retry grace, not after', () => {
    expect(plusIsLive({ tier: 'PLUS', status: 'PAST_DUE', currentPeriodEnd: new Date('2026-11-13T00:00:00Z') }, now)).toBe(true);
    expect(plusIsLive({ tier: 'PLUS', status: 'PAST_DUE', currentPeriodEnd: new Date('2026-11-01T00:00:00Z') }, now)).toBe(false);
  });

  it('never honours a non-PLUS tier or a canceled row', () => {
    expect(plusIsLive({ tier: 'PREMIUM', status: 'ACTIVE', currentPeriodEnd: null }, now)).toBe(false);
    expect(plusIsLive({ tier: 'PLUS', status: 'CANCELED', currentPeriodEnd: new Date('2026-12-01T00:00:00Z') }, now)).toBe(false);
    expect(plusIsLive({ tier: 'PLUS', status: 'INCOMPLETE', currentPeriodEnd: null }, now)).toBe(false);
    expect(plusIsLive(null, now)).toBe(false);
  });
});

// ─── Double Impact Hour across a DST boundary ─────────────────────────────

describe('getDoubleImpactWindow', () => {
  const creator = { doubleImpactDay: 4, doubleImpactHour: 21, doubleImpactTz: 'America/New_York' }; // Thu 9pm ET

  it('is active during the declared hour (EST, UTC-5)', () => {
    // Thu 2026-11-12 21:30 ET === 2026-11-13T02:30Z
    const w = getDoubleImpactWindow(creator, new Date('2026-11-13T02:30:00Z'));
    expect(w.active).toBe(true);
    expect(w.startsAt).toBe('2026-11-13T02:00:00.000Z');
    expect(w.endsAt).toBe('2026-11-13T03:00:00.000Z');
    expect(w.label).toBe('Thu 9–10pm');
  });

  it('is NOT active one minute after it ends', () => {
    const w = getDoubleImpactWindow(creator, new Date('2026-11-13T03:01:00Z'));
    expect(w.active).toBe(false);
    // …and it rolls to next Thursday, not back to the one that just ended.
    expect(w.startsAt).toBe('2026-11-20T02:00:00.000Z');
  });

  it('tracks the DST shift: the same wall hour is UTC-4 in summer', () => {
    // Thu 2026-07-16 21:00 EDT === 2026-07-17T01:00Z (one hour earlier in UTC
    // than the November window) — proof the tz is resolved per occurrence,
    // not with a frozen offset.
    const w = getDoubleImpactWindow(creator, new Date('2026-07-17T01:30:00Z'));
    expect(w.active).toBe(true);
    expect(w.startsAt).toBe('2026-07-17T01:00:00.000Z');
  });

  it('respects a different declared zone (Africa/Tunis, UTC+1)', () => {
    const tunis = { doubleImpactDay: 5, doubleImpactHour: 20, doubleImpactTz: 'Africa/Tunis' };
    // Fri 2026-11-13 20:00 Tunis === 2026-11-13T19:00Z
    const w = getDoubleImpactWindow(tunis, new Date('2026-11-13T19:10:00Z'));
    expect(w.active).toBe(true);
    expect(w.startsAt).toBe('2026-11-13T19:00:00.000Z');
    expect(w.label).toBe('Fri 8–9pm');
  });

  it('defaults to America/New_York when the creator left tz empty', () => {
    const w = getDoubleImpactWindow(
      { doubleImpactDay: 4, doubleImpactHour: 21, doubleImpactTz: null },
      new Date('2026-11-13T02:30:00Z'),
    );
    expect(w.active).toBe(true);
    expect(w.startsAt).toBe('2026-11-13T02:00:00.000Z');
  });

  it('is inert when the creator declared no window', () => {
    expect(getDoubleImpactWindow({ doubleImpactDay: null, doubleImpactHour: null, doubleImpactTz: null })).toEqual({
      active: false,
      startsAt: null,
      endsAt: null,
      label: null,
    });
    expect(getDoubleImpactWindow(null).active).toBe(false);
  });

  it('labels hours that cross noon and midnight correctly', () => {
    expect(doubleImpactLabel(4, 21)).toBe('Thu 9–10pm');
    expect(doubleImpactLabel(4, 23)).toBe('Thu 11pm–12am');
    expect(doubleImpactLabel(0, 12)).toBe('Sun 12–1pm');
    expect(doubleImpactLabel(1, 0)).toBe('Mon 12–1am');
    expect(doubleImpactLabel(6, 11)).toBe('Sat 11am–12pm');
  });
});
