import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'net';

// ─── Harness ──────────────────────────────────────────────────────────────
// The gift route's rules (price × quantity, the Plus-only gate, the self-gift
// reject, the off-live hold) are the money-critical part of this lane, and
// they only exist inside the handler. So the real router is mounted on a real
// express app with Prisma, sockets, push and Plus stubbed out.

const h = vi.hoisted(() => ({
  // mutable identity of the caller
  caller: { userId: 'fan_1', role: 'VIEWER' },
  isPlus: vi.fn(),
  scoreMultiplier: vi.fn(),
  db: {
    user: { threadBalance: 1000, displayName: 'Fan One', username: 'fanone', avatarUrl: null as string | null },
    stream: null as any,
    creator: null as any,
  },
  giftCreate: vi.fn(),
  userUpdate: vi.fn(),
  creatorUpdate: vi.fn(),
  chatCreate: vi.fn(),
  emits: [] as Array<{ room: string; event: string; payload: any }>,
  notifyGift: vi.fn(),
}));

vi.mock('../../src/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = h.caller;
    next();
  },
  authenticateEvenClosed: (_req: any, _res: any, next: any) => next(),
  optionalAuth: (req: any, _res: any, next: any) => next(),
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../src/utils/prisma', () => {
  const client: any = {
    user: {
      findUnique: vi.fn(async () => h.db.user),
      findMany: vi.fn(async () => []),
      update: h.userUpdate,
    },
    stream: { findUnique: vi.fn(async () => h.db.stream), findFirst: vi.fn(async () => null) },
    creatorProfile: {
      findUnique: vi.fn(async () => h.db.creator),
      update: h.creatorUpdate,
    },
    gift: {
      create: h.giftCreate,
      findUnique: vi.fn(async () => null),
      aggregate: vi.fn(async () => ({ _sum: { threads: 0 } })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    chatMessage: { create: h.chatCreate },
    ageCheck: { findMany: vi.fn(async () => []) }, // no birth date given: gifts work as before
    reel: { findMany: vi.fn(async () => []) },
    payoutRequest: { findFirst: vi.fn(async () => null), create: vi.fn(), findMany: vi.fn(async () => []) },
    threadPurchase: { create: vi.fn(), findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    webhookEventLog: { findUnique: vi.fn(async () => null), create: vi.fn() },
    subscription: { findUnique: vi.fn(async () => null), updateMany: vi.fn() },
  };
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

vi.mock('../../src/services/plus', () => ({
  OFFLIVE_HOLD_DAYS: 14,
  isPlus: h.isPlus,
  scoreMultiplierFor: h.scoreMultiplier,
  handlePlusStripeEvent: vi.fn(async () => false),
}));

vi.mock('../../src/services/streaming/chat', () => ({
  getSubscriptionBadge: vi.fn(async () => null),
}));

vi.mock('../../src/services/viewerFlair', () => ({
  getViewerFlair: vi.fn(async () => ({ level: 2, club: false, plus: true })),
}));

vi.mock('../../src/services/notifications', () => ({
  notifyGiftReceived: h.notifyGift,
}));

vi.mock('../../src/services/email', () => ({
  sendModerationAlert: vi.fn(async () => undefined),
}));

vi.mock('../../src/services/appleIap', () => ({
  verifyAppleTransaction: vi.fn(),
  verifyAppleNotification: vi.fn(),
}));

import { threadRouter } from '../../src/routes/threads';
import { errorHandler } from '../../src/middleware/error';

let baseUrl: string;
let server: any;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/threads', threadRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const LIVE_STREAM = { id: 'st_1', creatorId: 'cp_1', status: 'LIVE' };
const CREATOR = {
  id: 'cp_1',
  userId: 'creator_1',
  isOnboarded: true,
  doubleImpactDay: null,
  doubleImpactHour: null,
  doubleImpactTz: null,
  user: { hiddenFromPublic: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.caller = { userId: 'fan_1', role: 'VIEWER' };
  h.db.user = { threadBalance: 1000, displayName: 'Fan One', username: 'fanone', avatarUrl: null };
  h.db.stream = { ...LIVE_STREAM };
  h.db.creator = { ...CREATOR };
  h.emits.length = 0;
  h.isPlus.mockResolvedValue(false);
  h.scoreMultiplier.mockResolvedValue(1);
  h.userUpdate.mockResolvedValue({ threadBalance: 0 });
  h.creatorUpdate.mockResolvedValue({});
  h.chatCreate.mockResolvedValue({ id: 'chat_1' });
  h.notifyGift.mockResolvedValue(undefined);
  h.giftCreate.mockImplementation(async ({ data }: any) => ({
    id: 'gift_1',
    giftType: data.giftType,
    threads: data.threads,
    quantity: data.quantity,
    surface: data.surface,
    scoreMultiplier: data.scoreMultiplier,
    holdUntil: data.holdUntil,
  }));
});

async function sendGift(body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/threads/gift`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

// ─── Price × quantity is server-authoritative ─────────────────────────────

describe('POST /gift — price × quantity', () => {
  it('charges unit price × quantity, never the client-submitted amount', async () => {
    h.db.user.threadBalance = 5000;
    const res = await sendGift({ streamId: 'st_1', giftType: 'rose', quantity: 10, threads: 1 });

    expect(res.status).toBe(200);
    expect(res.body.gift.threads).toBe(100); // rose 10 × 10
    expect(res.body.gift.quantity).toBe(10);
    expect(res.body.balance).toBe(4900);
    expect(h.userUpdate).toHaveBeenCalledWith({
      where: { id: 'fan_1' },
      data: { threadBalance: { decrement: 100 } },
    });
    expect(h.creatorUpdate).toHaveBeenCalledWith({
      where: { id: 'cp_1' },
      data: { threadBalance: { increment: 100 } },
    });
  });

  it('defaults quantity to 1', async () => {
    const res = await sendGift({ streamId: 'st_1', giftType: 'crown' });
    expect(res.status).toBe(200);
    expect(res.body.gift.threads).toBe(500);
    expect(res.body.gift.quantity).toBe(1);
  });

  it('rejects a quantity outside {1,10,99}', async () => {
    const res = await sendGift({ streamId: 'st_1', giftType: 'rose', quantity: 7 });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Quantity must be one of/);
  });

  it('rejects an unknown gift type', async () => {
    const res = await sendGift({ streamId: 'st_1', giftType: 'yacht' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Unknown gift type/);
  });

  it('prices halo at 750 and multiplies it', async () => {
    h.isPlus.mockResolvedValue(true);
    h.db.user.threadBalance = 80_000;
    const res = await sendGift({ streamId: 'st_1', giftType: 'halo', quantity: 99 });
    expect(res.status).toBe(200);
    expect(res.body.gift.threads).toBe(74_250); // 750 × 99
  });
});

// ─── The Plus-only gate ───────────────────────────────────────────────────

describe('POST /gift — PLUS_ONLY_GIFTS', () => {
  it('403 PLUS_REQUIRED for a non-member sending halo, and spends nothing', async () => {
    h.isPlus.mockResolvedValue(false);
    h.db.user.threadBalance = 10_000;

    const res = await sendGift({ streamId: 'st_1', giftType: 'halo' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLUS_REQUIRED');
    expect(res.body.error.code).toBe('PLUS_REQUIRED');
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.giftCreate).not.toHaveBeenCalled();
  });

  it('lets a Plus member send halo', async () => {
    h.isPlus.mockResolvedValue(true);
    h.db.user.threadBalance = 10_000;
    const res = await sendGift({ streamId: 'st_1', giftType: 'halo' });
    expect(res.status).toBe(200);
    expect(res.body.gift.giftType).toBe('halo');
  });

  it('never gates a normal gift on Plus', async () => {
    h.isPlus.mockResolvedValue(false);
    const res = await sendGift({ streamId: 'st_1', giftType: 'heart' });
    expect(res.status).toBe(200);
  });
});

// ─── Self-gifting is rejected on EVERY path ───────────────────────────────

describe('POST /gift — self-gift', () => {
  it('400 SELF_GIFT on the live path', async () => {
    h.caller = { userId: 'creator_1', role: 'CREATOR' };
    const res = await sendGift({ streamId: 'st_1', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SELF_GIFT');
    expect(h.userUpdate).not.toHaveBeenCalled();
  });

  it('400 SELF_GIFT on the off-live path', async () => {
    h.caller = { userId: 'creator_1', role: 'CREATOR' };
    const res = await sendGift({ creatorId: 'cp_1', surface: 'profile', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SELF_GIFT');
    expect(h.giftCreate).not.toHaveBeenCalled();
  });
});

// ─── Insufficient balance ─────────────────────────────────────────────────

describe('POST /gift — insufficient balance', () => {
  it('402 INSUFFICIENT_THREADS with balance + needed', async () => {
    h.db.user.threadBalance = 462;
    const res = await sendGift({ streamId: 'st_1', giftType: 'crown' });
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('INSUFFICIENT_THREADS');
    expect(res.body.balance).toBe(462);
    expect(res.body.needed).toBe(500);
    // the client's "38 short" row
    expect(res.body.needed - res.body.balance).toBe(38);
  });
});

// ─── Off-live rail ────────────────────────────────────────────────────────

describe('POST /gift — off-live', () => {
  it('holds off-live gifts for OFFLIVE_HOLD_DAYS and emits offstage', async () => {
    const before = Date.now();
    const res = await sendGift({ creatorId: 'cp_1', surface: 'profile', giftType: 'crown' });

    expect(res.status).toBe(200);
    const hold = new Date(res.body.gift.holdUntil).getTime();
    expect(hold).toBeGreaterThanOrEqual(before + 14 * 24 * 60 * 60 * 1000 - 5000);
    expect(hold).toBeLessThanOrEqual(Date.now() + 14 * 24 * 60 * 60 * 1000 + 5000);

    // No stream → no chat message, and the creator is reached directly.
    expect(h.chatCreate).not.toHaveBeenCalled();
    const offstage = h.emits.find((e) => e.event === 'gift-received-offstage');
    expect(offstage?.room).toBe('user:creator_1');
    expect(offstage?.payload.cents).toBe(238); // 500 threads @ 210/$1
    expect(offstage?.payload.surface).toBe('profile');
    expect(h.emits.find((e) => e.event === 'gift-received')).toBeUndefined();
  });

  it('holds a live gift for LIVE_HOLD_DAYS, and emits gift-received to the stream room', async () => {
    const res = await sendGift({ streamId: 'st_1', giftType: 'rose' });
    const days = (new Date(res.body.gift.holdUntil).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);
    const live = h.emits.find((e) => e.event === 'gift-received');
    expect(live?.room).toBe('stream:st_1');
    expect(live?.payload.senderPlus).toBe(true);
    expect(live?.payload.quantity).toBe(1);
    expect(live?.payload.scoreMultiplier).toBe(1);
    expect(live?.payload.surface).toBe('live');
    expect(h.emits.find((e) => e.event === 'gift-received-offstage')).toBeUndefined();
  });

  it('400 CREATOR_NOT_READY when the creator never onboarded', async () => {
    h.db.creator = { ...CREATOR, isOnboarded: false };
    const res = await sendGift({ creatorId: 'cp_1', surface: 'profile', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CREATOR_NOT_READY');
  });

  it('400 CREATOR_NOT_READY when the creator is hidden from public', async () => {
    h.db.creator = { ...CREATOR, user: { hiddenFromPublic: true } };
    const res = await sendGift({ creatorId: 'cp_1', surface: 'profile', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CREATOR_NOT_READY');
  });

  it('requires a surface when no streamId is given', async () => {
    const res = await sendGift({ creatorId: 'cp_1', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/surface is required/);
  });

  it('keeps the live guard: a non-LIVE stream is still rejected', async () => {
    h.db.stream = { ...LIVE_STREAM, status: 'ENDED' };
    const res = await sendGift({ streamId: 'st_1', giftType: 'rose' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Stream not found or not live');
  });

  it('stores the Double Impact score multiplier without doubling threads', async () => {
    h.scoreMultiplier.mockResolvedValue(2);
    const res = await sendGift({ streamId: 'st_1', giftType: 'crown' });
    expect(res.status).toBe(200);
    expect(res.body.gift.threads).toBe(500);        // payout number untouched
    expect(res.body.gift.scoreMultiplier).toBe(2);  // score only
  });
});
