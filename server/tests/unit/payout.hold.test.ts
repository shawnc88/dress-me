import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'net';

// ─── Held-threads cap ─────────────────────────────────────────────────────
// Off-live gifts credit the creator's balance immediately but can't be
// withdrawn for OFFLIVE_HOLD_DAYS. The payout request must therefore cap at
// threadBalance − heldThreads — otherwise the 14-day anti-laundering hold is
// decorative.

const h = vi.hoisted(() => ({
  caller: { userId: 'creator_user', role: 'CREATOR' },
  creator: null as any,
  heldSum: 0 as number | null,
  nextHold: null as Date | null,
  payoutCreate: vi.fn(),
  creatorUpdate: vi.fn(),
  pending: null as any,
}));

vi.mock('../../src/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = h.caller;
    next();
  },
  authenticateEvenClosed: (_req: any, _res: any, next: any) => next(),
  optionalAuth: (_req: any, _res: any, next: any) => next(),
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../src/utils/prisma', () => {
  const client: any = {
    user: { findUnique: vi.fn(async () => null), update: vi.fn() },
    ageCheck: { findMany: vi.fn(async () => []) },
    stream: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
    creatorProfile: {
      findUnique: vi.fn(async () => h.creator),
      update: h.creatorUpdate,
    },
    gift: {
      aggregate: vi.fn(async () => ({ _sum: { threads: h.heldSum } })),
      findFirst: vi.fn(async () => (h.nextHold ? { holdUntil: h.nextHold } : null)),
      findMany: vi.fn(async () => []),
      create: vi.fn(),
    },
    chatMessage: { create: vi.fn() },
    reel: { findMany: vi.fn(async () => []) },
    payoutRequest: {
      findFirst: vi.fn(async () => h.pending),
      create: h.payoutCreate,
      findMany: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _sum: { amountCents: null } })),
    },
    payoutReviewFlag: { findMany: vi.fn(async () => []) },
    $executeRaw: vi.fn(async () => 0),
    threadPurchase: { create: vi.fn(), findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    webhookEventLog: { findUnique: vi.fn(async () => null), create: vi.fn() },
    subscription: { findUnique: vi.fn(async () => null), updateMany: vi.fn() },
  };
  client.$transaction = async (fn: any) => fn(client);
  return { prisma: client };
});

vi.mock('../../src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../src/services/plus', () => ({
  OFFLIVE_HOLD_DAYS: 14,
  isPlus: vi.fn(async () => false),
  scoreMultiplierFor: vi.fn(async () => 1),
  handlePlusStripeEvent: vi.fn(async () => false),
}));
vi.mock('../../src/services/streaming/chat', () => ({ getSubscriptionBadge: vi.fn(async () => null) }));
vi.mock('../../src/services/viewerFlair', () => ({
  getViewerFlair: vi.fn(async () => ({ level: 0, club: false, plus: false })),
}));
vi.mock('../../src/services/notifications', () => ({ notifyGiftReceived: vi.fn(async () => undefined) }));
vi.mock('../../src/services/email', () => ({ sendModerationAlert: vi.fn(async () => undefined) }));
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

beforeEach(() => {
  vi.clearAllMocks();
  h.caller = { userId: 'creator_user', role: 'CREATOR' };
  h.creator = { id: 'cp_1', userId: 'creator_user', threadBalance: 0, payoutMethod: null, payoutHandle: null };
  h.heldSum = 0;
  h.nextHold = null;
  h.pending = null;
  h.payoutCreate.mockResolvedValue({ id: 'pr_1' });
  h.creatorUpdate.mockResolvedValue({});
});

async function requestPayout() {
  const res = await fetch(`${baseUrl}/api/threads/request-payout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'wise', handle: 'shawn@example.com' }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function getPayouts() {
  const res = await fetch(`${baseUrl}/api/threads/payouts`);
  return { status: res.status, body: (await res.json()) as any };
}

describe('request-payout held-threads cap', () => {
  it('pays out only the cleared Threads when some are still holding', async () => {
    // 5,000 banked, 1,000 still clearing → withdrawable 4,000 = $19.05
    h.creator.threadBalance = 5_000;
    h.heldSum = 1_000;
    h.nextHold = new Date('2026-11-28T00:00:00Z');

    const res = await requestPayout();

    expect(res.status).toBe(200);
    expect(res.body.payoutUsd).toBe('19.05');
    expect(res.body.threadsDeducted).toBe(4_000);
    expect(h.payoutCreate).toHaveBeenCalledWith({
      data: {
        creatorId: 'cp_1', amountCents: 1905, threads: 4_000, method: 'wise', handle: 'shawn@example.com',
        needsReview: false, reviewAmountCents: 0, reviewReason: null,
      },
    });
    // Held Threads stay on the balance — only the cleared ones are escrowed.
    expect(h.creatorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ threadBalance: { decrement: 4_000 } }) }),
    );
  });

  it('400 HELD with heldThreads + nextClearAt when the hold drops it under $10', async () => {
    // 3,000 banked but 2,000 are clearing → only $4.76 is actually available
    h.creator.threadBalance = 3_000;
    h.heldSum = 2_000;
    h.nextHold = new Date('2026-11-28T00:00:00Z');

    const res = await requestPayout();

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('HELD');
    expect(res.body.heldThreads).toBe(2_000);
    expect(res.body.nextClearAt).toBe('2026-11-28T00:00:00.000Z');
    expect(res.body.withdrawableThreads).toBe(1_000);
    expect(h.payoutCreate).not.toHaveBeenCalled();
  });

  it('keeps the plain minimum message when nothing is held', async () => {
    h.creator.threadBalance = 500;
    h.heldSum = 0;

    const res = await requestPayout();

    expect(res.status).toBe(400);
    expect(res.body.code).toBeUndefined();
    expect(res.body.error.message).toMatch(/Minimum payout is \$10\.00/);
  });

  it('treats a null aggregate (no gifts at all) as zero held', async () => {
    h.creator.threadBalance = 2_100;
    h.heldSum = null;

    const res = await requestPayout();

    expect(res.status).toBe(200);
    expect(res.body.threadsDeducted).toBe(2_100);
  });

  it('GET /payouts reports heldThreads, nextClearAt and withdrawable', async () => {
    h.creator.threadBalance = 5_000;
    h.heldSum = 1_250;
    h.nextHold = new Date('2026-11-28T00:00:00Z');

    const res = await getPayouts();

    expect(res.status).toBe(200);
    expect(res.body.balance).toBe(5_000);
    expect(res.body.heldThreads).toBe(1_250);
    expect(res.body.withdrawable).toBe(3_750);
    expect(res.body.nextClearAt).toBe('2026-11-28T00:00:00.000Z');
    expect(res.body.payoutRate).toBe(210);
  });
});
