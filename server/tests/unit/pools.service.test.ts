import { beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Harness ──────────────────────────────────────────────────────────────
// A club pool moves real Threads: debit at chip time, one Gift row per
// contributor on fire, every Thread back on a refund. Those are balance
// invariants, so the stub here is a small in-memory database rather than a
// pile of per-call mocks — the test can then assert the LEDGER, not the calls.

type Row = Record<string, any>;

const h = vi.hoisted(() => {
  const data: Record<string, Row[]> = {
    user: [],
    creatorProfile: [],
    stream: [],
    fanClubMember: [],
    giftPool: [],
    giftPoolContribution: [],
    gift: [],
    chatMessage: [],
    userBlock: [],
    ageCheck: [], // no birth date given: pools work as before
    // Nobody here has a refunded payment; tests/unit/payouts.db.test.ts covers that.
    threadPurchase: [],
    threadDrop: [],
    payoutReviewFlag: [],
  };

  let seq = 0;
  const nextId = (p: string) => `${p}_${++seq}`;

  /** Supports equality, gt/gte/lt/lte/in/notIn/not, OR/AND, compound keys. */
  const matches = (row: Row, where: any): boolean => {
    if (!where) return true;
    for (const [key, val] of Object.entries(where)) {
      if (key === 'OR') {
        if (!(val as any[]).some((w) => matches(row, w))) return false;
        continue;
      }
      if (key === 'AND') {
        if (!(val as any[]).every((w) => matches(row, w))) return false;
        continue;
      }
      // Prisma compound unique: { creatorId_userId: { creatorId, userId } }
      if (key.includes('_') && val && typeof val === 'object' && !(val instanceof Date)) {
        if (!matches(row, val)) return false;
        continue;
      }
      const rv = row[key];
      if (val && typeof val === 'object' && !(val instanceof Date)) {
        for (const [op, ov] of Object.entries(val as any)) {
          if (op === 'gt' && !(rv > (ov as any))) return false;
          if (op === 'gte' && !(rv >= (ov as any))) return false;
          if (op === 'lt' && !(rv < (ov as any))) return false;
          if (op === 'lte' && !(rv <= (ov as any))) return false;
          if (op === 'in' && !(ov as any[]).includes(rv)) return false;
          if (op === 'notIn' && (ov as any[]).includes(rv)) return false;
          if (op === 'not' && rv === ov) return false;
        }
        continue;
      }
      if (rv !== val) return false;
    }
    return true;
  };

  const applyData = (row: Row, patch: Row) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === 'object' && !(v instanceof Date) && ('increment' in v || 'decrement' in v)) {
        const delta = (v as any).increment ?? -(v as any).decrement;
        row[k] = (row[k] || 0) + delta;
      } else {
        row[k] = v;
      }
    }
    return row;
  };

  const sortRows = (rows: Row[], orderBy: any) => {
    if (!orderBy) return rows;
    const [field, dir] = Object.entries(orderBy)[0] as [string, string];
    return [...rows].sort((a, b) => {
      const av = a[field];
      const bv = b[field];
      const cmp = av === bv ? 0 : av > bv ? 1 : -1;
      return dir === 'desc' ? -cmp : cmp;
    });
  };

  // Prisma column defaults the fake has to honour (the engine applies these,
  // and a pool with no `status` is not an OPEN pool).
  const defaults: Record<string, Row> = {
    giftPool: { status: 'OPEN', raised: 0, sendPartial: false },
    gift: { quantity: 1, scoreMultiplier: 1, surface: 'live' },
    user: { threadBalance: 0 },
    chatMessage: { type: 'TEXT', isDeleted: false },
  };

  const table = (name: string) => ({
    findUnique: async ({ where }: any) => data[name].find((r) => matches(r, where)) ?? null,
    findFirst: async ({ where, orderBy }: any = {}) =>
      sortRows(data[name].filter((r) => matches(r, where)), orderBy)[0] ?? null,
    findMany: async ({ where, orderBy, take }: any = {}) => {
      let rows = sortRows(data[name].filter((r) => matches(r, where)), orderBy);
      if (take) rows = rows.slice(0, take);
      return rows;
    },
    count: async ({ where }: any = {}) => data[name].filter((r) => matches(r, where)).length,
    create: async ({ data: d }: any) => {
      const row: Row = {
        id: d.id || nextId(name),
        createdAt: new Date(),
        ...(defaults[name] || {}),
        ...d,
      };
      data[name].push(row);
      return row;
    },
    update: async ({ where, data: d }: any) => {
      const row = data[name].find((r) => matches(r, where));
      if (!row) throw new Error(`${name} row not found`);
      return applyData(row, d);
    },
    updateMany: async ({ where, data: d }: any) => {
      const rows = data[name].filter((r) => matches(r, where));
      rows.forEach((r) => applyData(r, d));
      return { count: rows.length };
    },
    delete: async ({ where }: any) => {
      const i = data[name].findIndex((r) => matches(r, where));
      const [row] = data[name].splice(i, 1);
      return row;
    },
    aggregate: async ({ where, _sum }: any) => {
      const rows = data[name].filter((r) => matches(r, where));
      const out: Row = { _sum: {} };
      for (const field of Object.keys(_sum || {})) {
        out._sum[field] = rows.reduce((s, r) => s + (r[field] || 0), 0);
      }
      return out;
    },
  });

  return { data, table, matches, emits: [] as Array<{ room: string; event: string; payload: any }> };
});

vi.mock('../../src/utils/prisma', () => {
  const client: any = {};
  for (const name of [
    'user',
    'creatorProfile',
    'stream',
    'fanClubMember',
    'giftPool',
    'giftPoolContribution',
    'gift',
    'chatMessage',
    'userBlock',
    'ageCheck',
    'threadPurchase',
    'threadDrop',
    'payoutReviewFlag',
  ]) {
    client[name] = h.table(name);
  }
  // giftPool.findUnique with `include: { contributions }`
  const rawPoolFind = client.giftPool.findUnique;
  client.giftPool.findUnique = async (args: any) => {
    const row = await rawPoolFind(args);
    if (!row) return null;
    if (args?.include?.contributions) {
      return {
        ...row,
        contributions: h.data.giftPoolContribution.filter((c) => c.poolId === row.id),
      };
    }
    return row;
  };
  client.$executeRaw = async () => 0; // advisory locks
  client.$transaction = async (fn: any) => fn(client);
  return { prisma: client };
});

vi.mock('../../src/index', () => ({
  io: {
    to: (room: string) => ({
      emit: (event: string, payload: any) => h.emits.push({ room, event, payload }),
    }),
  },
}));

const plusUsers = new Set<string>();
const doubleImpactOn = { value: false };

vi.mock('../../src/services/plus', () => ({
  isPlus: async (userId: string) => plusUsers.has(userId),
  scoreMultiplierFor: async (userId: string) =>
    doubleImpactOn.value && plusUsers.has(userId) ? 2 : 1,
}));

vi.mock('../../src/services/streaming/chat', () => ({
  getSubscriptionBadge: async () => null,
}));

vi.mock('../../src/services/viewerFlair', () => ({
  getViewerFlair: async () => ({ level: 2, club: true, plus: false }),
  spendLevel: () => 2,
}));

vi.mock('../../src/services/notifications', () => ({
  notifyGiftReceived: vi.fn(async () => undefined),
  createNotification: vi.fn(async () => undefined),
}));

import {
  POOL_MIN_CHIP,
  allocateProRata,
  chipIn,
  closePool,
  getActivePool,
  openPool,
  resolveExpiredPool,
} from '../../src/services/pools';

const CREATOR = 'creator_1';
const CREATOR_USER = 'creator_user_1';
const STREAM = 'stream_1';

function seed(opts: { fans?: Array<{ id: string; balance: number; club?: boolean }> } = {}) {
  for (const key of Object.keys(h.data)) h.data[key] = [];
  h.emits.length = 0;
  plusUsers.clear();
  doubleImpactOn.value = false;

  h.data.user.push(
    { id: CREATOR_USER, username: 'amira', displayName: 'Amira', avatarUrl: 'a.jpg', threadBalance: 0 },
  );
  h.data.creatorProfile.push({
    id: CREATOR,
    userId: CREATOR_USER,
    threadBalance: 0,
    totalEarnings: 0,
    isOnboarded: true,
    doubleImpactDay: null,
    doubleImpactHour: null,
    doubleImpactTz: null,
    user: { displayName: 'Amira', username: 'amira' },
  });
  h.data.stream.push({ id: STREAM, creatorId: CREATOR, status: 'LIVE' });

  const fans = opts.fans ?? [
    { id: 'fan_a', balance: 1000, club: true },
    { id: 'fan_b', balance: 1000, club: true },
    { id: 'fan_c', balance: 1000, club: true },
  ];
  for (const f of fans) {
    h.data.user.push({
      id: f.id,
      username: f.id,
      displayName: f.id.toUpperCase(),
      avatarUrl: `${f.id}.jpg`,
      threadBalance: f.balance,
    });
    if (f.club !== false) h.data.fanClubMember.push({ id: `m_${f.id}`, creatorId: CREATOR, userId: f.id });
  }
}

const balanceOf = (id: string) => h.data.user.find((u) => u.id === id)!.threadBalance;
const creatorBalance = () => h.data.creatorProfile[0].threadBalance;
const eventsNamed = (name: string) => h.emits.filter((e) => e.event === name);

beforeEach(() => {
  vi.clearAllMocks();
  seed();
});

// ─── Opening ──────────────────────────────────────────────────────────────

describe('openPool', () => {
  it('opens a 60-second Crown pool for a club member and announces it', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    expect(pool.target).toBe(500);
    expect(pool.raised).toBe(0);
    expect(pool.status).toBe('OPEN');
    expect(new Date(pool.expiresAt).getTime() - Date.now()).toBeGreaterThan(55_000);
    expect(pool.clubName).toBe('Amira’s club');
    expect(eventsNamed('pool:opened')).toHaveLength(1);
    expect(eventsNamed('pool:opened')[0].room).toBe(`stream:${STREAM}`);
  });

  it('refuses a non-member with CLUB_REQUIRED', async () => {
    seed({ fans: [{ id: 'outsider', balance: 1000, club: false }] });
    await expect(
      openPool({ openerId: 'outsider', streamId: STREAM, giftType: 'crown' }),
    ).rejects.toMatchObject({ code: 'CLUB_REQUIRED', statusCode: 403 });
  });

  it('requires a Plus opener for a Halo pool', async () => {
    await expect(
      openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'halo' }),
    ).rejects.toMatchObject({ code: 'PLUS_REQUIRED', statusCode: 403 });

    plusUsers.add('fan_a');
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'halo' });
    expect(pool.target).toBe(750);
  });

  it('refuses gifts below the pooling floor', async () => {
    await expect(
      openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'rose' as any }),
    ).rejects.toMatchObject({ code: 'POOL_GIFT_INVALID' });
  });

  it('refuses a room that is not live', async () => {
    h.data.stream[0].status = 'ENDED';
    await expect(
      openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' }),
    ).rejects.toMatchObject({ code: 'STREAM_NOT_LIVE' });
  });

  it('refuses the creator pooling for themselves', async () => {
    h.data.fanClubMember.push({ id: 'm_self', creatorId: CREATOR, userId: CREATOR_USER });
    await expect(
      openPool({ openerId: CREATOR_USER, streamId: STREAM, giftType: 'crown' }),
    ).rejects.toMatchObject({ code: 'SELF_GIFT' });
  });

  it('allows exactly ONE open pool per room', async () => {
    await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await expect(
      openPool({ openerId: 'fan_b', streamId: STREAM, giftType: 'diamond' }),
    ).rejects.toMatchObject({ code: 'POOL_ALREADY_OPEN', statusCode: 409 });
  });

  it('holds a 120 s cooldown after a pool fell short', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 50);

    // Force expiry and let it refund.
    h.data.giftPool[0].expiresAt = new Date(Date.now() - 1_000);
    await resolveExpiredPool(pool.id);
    expect(h.data.giftPool[0].status).toBe('REFUNDED');

    await expect(
      openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' }),
    ).rejects.toMatchObject({ code: 'POOL_COOLDOWN', statusCode: 429 });

    // Two minutes later the room is free again.
    h.data.giftPool[0].expiresAt = new Date(Date.now() - 121_000);
    const second = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    expect(second.status).toBe('OPEN');
  });

  it('caps the room at 3 pools per 10 minutes', async () => {
    for (let i = 0; i < 3; i++) {
      const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
      await closePool(pool.id, 'fan_a');
    }
    await expect(
      openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' }),
    ).rejects.toMatchObject({ code: 'POOL_RATE_LIMIT', statusCode: 429 });
  });

  it('does NOT put a deliberate close on cooldown', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await closePool(pool.id, 'fan_a');
    expect(h.data.giftPool[0].status).toBe('CLOSED');
    const second = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    expect(second.status).toBe('OPEN');
  });
});

// ─── Chipping ─────────────────────────────────────────────────────────────

describe('chipIn', () => {
  it('debits the contributor and escrows the Threads on the pool', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    const result = await chipIn(pool.id, 'fan_a', 200);

    expect(result.contributed).toBe(200);
    expect(result.balance).toBe(800);
    expect(balanceOf('fan_a')).toBe(800);
    expect(result.pool.raised).toBe(200);
    // Escrow: the creator is NOT paid until the pool fires.
    expect(creatorBalance()).toBe(0);
    expect(eventsNamed('pool:progress')).toHaveLength(1);
  });

  it('clamps the last chip to what is remaining', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 400);
    const result = await chipIn(pool.id, 'fan_b', 300); // only 100 left
    expect(result.contributed).toBe(100);
    expect(balanceOf('fan_b')).toBe(900);
  });

  it('refuses a chip under the 10-Thread floor', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await expect(chipIn(pool.id, 'fan_a', POOL_MIN_CHIP - 1)).rejects.toMatchObject({
      code: 'MIN_CHIP',
    });
  });

  it('refuses a non-member, the creator, and a blocked fan', async () => {
    seed({
      fans: [
        { id: 'fan_a', balance: 1000, club: true },
        { id: 'outsider', balance: 1000, club: false },
        { id: 'blocked_fan', balance: 1000, club: true },
      ],
    });
    h.data.userBlock.push({ id: 'b1', blockerId: CREATOR_USER, blockedId: 'blocked_fan' });
    h.data.fanClubMember.push({ id: 'm_self', creatorId: CREATOR, userId: CREATOR_USER });

    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await expect(chipIn(pool.id, 'outsider', 50)).rejects.toMatchObject({ code: 'CLUB_REQUIRED' });
    await expect(chipIn(pool.id, CREATOR_USER, 50)).rejects.toMatchObject({ code: 'SELF_GIFT' });
    await expect(chipIn(pool.id, 'blocked_fan', 50)).rejects.toMatchObject({ code: 'BLOCKED' });
  });

  it('refuses a chip the balance cannot cover and leaves the balance alone', async () => {
    seed({ fans: [{ id: 'fan_a', balance: 30, club: true }] });
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await expect(chipIn(pool.id, 'fan_a', 100)).rejects.toMatchObject({
      code: 'INSUFFICIENT_THREADS',
      statusCode: 402,
    });
    expect(balanceOf('fan_a')).toBe(30);
  });
});

// ─── Firing ───────────────────────────────────────────────────────────────

describe('firing on target', () => {
  it('fires the moment the target is reached — not at 0:00 — and never waits', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    const expiresAt = new Date(h.data.giftPool[0].expiresAt).getTime();

    await chipIn(pool.id, 'fan_a', 200);
    await chipIn(pool.id, 'fan_b', 200);
    expect(h.data.giftPool[0].status).toBe('OPEN');

    const final = await chipIn(pool.id, 'fan_c', 100);
    expect(final.fired).toBe(true);
    expect(h.data.giftPool[0].status).toBe('FIRED');
    // It fired well before the window would have closed.
    expect(Date.now()).toBeLessThan(expiresAt);
    expect(eventsNamed('pool:fired')).toHaveLength(1);
  });

  it('writes ONE Gift row per contributor, summed, with the pool id attached', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 100);
    await chipIn(pool.id, 'fan_a', 100); // two chips, one fan
    await chipIn(pool.id, 'fan_b', 200);
    await chipIn(pool.id, 'fan_c', 100);

    expect(h.data.gift).toHaveLength(3);
    const byFan = Object.fromEntries(h.data.gift.map((g) => [g.senderId, g]));
    expect(byFan.fan_a.threads).toBe(200);
    expect(byFan.fan_b.threads).toBe(200);
    expect(byFan.fan_c.threads).toBe(100);
    for (const gift of h.data.gift) {
      expect(gift.giftType).toBe('crown');
      expect(gift.poolId).toBe(pool.id);
      expect(gift.surface).toBe('live');
      expect(gift.streamId).toBe(STREAM);
      expect(gift.creatorId).toBe(CREATOR);
    }
    // The creator is credited the whole target, exactly once.
    expect(creatorBalance()).toBe(500);
  });

  it('emits exactly ONE gift-received, from the biggest contributor, with the pool', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 100);
    await chipIn(pool.id, 'fan_b', 300);
    await chipIn(pool.id, 'fan_c', 100);

    const gifts = eventsNamed('gift-received');
    expect(gifts).toHaveLength(1);
    const payload = gifts[0].payload;
    expect(payload.sender).toBe('FAN_B');
    expect(payload.threads).toBe(500);
    expect(payload.pool.contributors).toHaveLength(3);
    expect(payload.pool.clubName).toBe('Amira’s club');
    expect(payload.pool.openerId).toBe('fan_a');
    // 3+ fans → the effect hits one rung harder.
    expect(payload.poolBoost).toBe(true);
  });

  it('does not claim a poolBoost for a two-fan pool', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 250);
    await chipIn(pool.id, 'fan_b', 250);
    expect(eventsNamed('gift-received')[0].payload.poolBoost).toBe(false);
  });

  it('stores each contributor’s OWN Double Impact multiplier (score only)', async () => {
    doubleImpactOn.value = true;
    plusUsers.add('fan_b');

    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 250);
    await chipIn(pool.id, 'fan_b', 250);

    const byFan = Object.fromEntries(h.data.gift.map((g) => [g.senderId, g]));
    expect(byFan.fan_a.scoreMultiplier).toBe(1);
    expect(byFan.fan_b.scoreMultiplier).toBe(2);
    // Payout never doubles: the creator got the target, not 750.
    expect(creatorBalance()).toBe(500);
  });
});

// ─── Expiry ───────────────────────────────────────────────────────────────

describe('expiry', () => {
  it('refunds every Thread to every fan when the pool falls short', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 110);
    await chipIn(pool.id, 'fan_b', 200);

    h.data.giftPool[0].expiresAt = new Date(Date.now() - 1);
    await resolveExpiredPool(pool.id);

    expect(h.data.giftPool[0].status).toBe('REFUNDED');
    expect(balanceOf('fan_a')).toBe(1000);
    expect(balanceOf('fan_b')).toBe(1000);
    expect(creatorBalance()).toBe(0);
    expect(h.data.gift).toHaveLength(0);

    const refunded = eventsNamed('pool:refunded');
    expect(refunded).toHaveLength(1);
    expect(refunded[0].payload).toMatchObject({
      poolId: pool.id,
      refundedThreads: 310,
      contributorCount: 2,
    });
  });

  it('converts to the largest affordable gift when "send what we raise" is on', async () => {
    const pool = await openPool({
      openerId: 'fan_a',
      streamId: STREAM,
      giftType: 'crown',
      sendPartial: true,
    });
    await chipIn(pool.id, 'fan_a', 200);
    await chipIn(pool.id, 'fan_b', 150); // 350 raised → Fireworks (300)

    h.data.giftPool[0].expiresAt = new Date(Date.now() - 1);
    await resolveExpiredPool(pool.id);

    expect(h.data.giftPool[0].status).toBe('FIRED');
    expect(h.data.gift.every((g) => g.giftType === 'fireworks')).toBe(true);
    // Pro-rata: 200/350 and 150/350 of 300 → 171 + 129 = 300 exactly.
    const total = h.data.gift.reduce((s, g) => s + g.threads, 0);
    expect(total).toBe(300);
    expect(creatorBalance()).toBe(300);
    // The remainder goes back: 350 − 300 = 50 across the two fans.
    expect(balanceOf('fan_a') + balanceOf('fan_b')).toBe(2000 - 300);
    expect(eventsNamed('gift-received')[0].payload.pool.partial).toBe(true);
  });

  it('refunds instead of converting when the room raised less than any gift', async () => {
    seed({ fans: [{ id: 'fan_a', balance: 1000, club: true }] });
    const pool = await openPool({
      openerId: 'fan_a',
      streamId: STREAM,
      giftType: 'crown',
      sendPartial: true,
    });
    // The 10-Thread floor still buys a Rose, so drop below it by hand to test
    // the "nothing is affordable" branch.
    await chipIn(pool.id, 'fan_a', 10);
    h.data.giftPoolContribution[0].threads = 0;
    h.data.giftPool[0].raised = 0;
    h.data.giftPool[0].expiresAt = new Date(Date.now() - 1);

    await resolveExpiredPool(pool.id);
    expect(h.data.giftPool[0].status).toBe('REFUNDED');
    expect(h.data.gift).toHaveLength(0);
  });

  it('is idempotent: resolving twice does not double-refund', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 100);
    h.data.giftPool[0].expiresAt = new Date(Date.now() - 1);

    await resolveExpiredPool(pool.id);
    await resolveExpiredPool(pool.id);
    expect(balanceOf('fan_a')).toBe(1000);
    expect(eventsNamed('pool:refunded')).toHaveLength(1);
  });
});

// ─── Close + read ─────────────────────────────────────────────────────────

describe('closePool / getActivePool', () => {
  it('lets the creator pull the plug and refunds in full', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 150);
    await closePool(pool.id, CREATOR_USER);
    expect(h.data.giftPool[0].status).toBe('CLOSED');
    expect(balanceOf('fan_a')).toBe(1000);
  });

  it('refuses a bystander', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await expect(closePool(pool.id, 'fan_b')).rejects.toMatchObject({ code: 'NOT_ALLOWED' });
  });

  it('returns the live pool for a room, and null once it is resolved', async () => {
    const pool = await openPool({ openerId: 'fan_a', streamId: STREAM, giftType: 'crown' });
    await chipIn(pool.id, 'fan_a', 50);
    const active = await getActivePool(STREAM);
    expect(active?.id).toBe(pool.id);
    expect(active?.raised).toBe(50);
    expect(active?.contributors[0]).toMatchObject({ userId: 'fan_a', threads: 50 });

    await closePool(pool.id, 'fan_a');
    expect(await getActivePool(STREAM)).toBeNull();
  });
});

// ─── The pro-rata split ───────────────────────────────────────────────────

describe('allocateProRata', () => {
  it('always sums to the total (largest remainder, never a lost Thread)', () => {
    const totals = new Map([
      ['a', 100],
      ['b', 150],
      ['c', 77],
    ]);
    for (const target of [300, 200, 50, 1, 327]) {
      const alloc = allocateProRata(totals, target);
      const sum = [...alloc.values()].reduce((a, b) => a + b, 0);
      expect(sum).toBe(Math.min(target, 327));
    }
  });

  it('hands everyone their own contribution back when the total covers it', () => {
    const totals = new Map([
      ['a', 100],
      ['b', 50],
    ]);
    const alloc = allocateProRata(totals, 500);
    expect(alloc.get('a')).toBe(100);
    expect(alloc.get('b')).toBe(50);
  });
});
