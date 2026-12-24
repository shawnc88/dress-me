import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { retrying, serializable } from '../utils/serializable';
import { env } from '../config/env';
import { GIFT_PRICE_BY_TYPE, largestGiftWithin } from '../utils/gifts';
import { buyerLock, flagGiftedShortfall, lockKey, returnThreads, withUnpaidThreads, type Tx } from './paymentLedger';
import { isPlus, scoreMultiplierFor } from './plus';
import { getSubscriptionBadge } from './streaming/chat';
import { getViewerFlair } from './viewerFlair';
import { notifyGiftReceived } from './notifications';
import { getBlockedUserIds } from '../utils/moderation';
import { mayGetGifts } from './ageCheck';
import { accountClosed, closedAsDeleted, closedCreatorIds, isClosedNow } from './closedAccounts';

// ─── "Send as club" — the gift pool ──────────────────────────────────────
//
// A fan-club member opens a 60-second pool for a gift nobody can afford
// alone; members chip Threads in; it fires the instant the target is hit (not
// at 0:00) or refunds every Thread if it falls short.
//
// Two rules make this safe to build on top of the existing gift economy:
//
//  1. Threads leave the contributor's balance AT CHIP TIME, inside the same
//     Serializable transaction shape /api/threads/gift uses. The pool holds
//     escrow; leaving the room cannot cancel a chip.
//  2. Firing writes ONE `Gift` row per contributor (giftType = the target,
//     threads = their contribution, poolId set). Leaderboards, wealth levels
//     and fan-club counts therefore need ZERO changes — a pooled Crown is
//     indistinguishable from individual gifts in every ledger that matters,
//     while the ROOM sees one banner in the club's name.
//
// Credit is individual (your 50 are yours); the club gets the banner.

/** Pooling below 500 is pointless — that's one Star. */
export const POOL_GIFT_TYPES = ['crown', 'halo', 'diamond'] as const;
export type PoolGiftType = (typeof POOL_GIFT_TYPES)[number];

export const POOL_WINDOW_MS = 60_000;
/** After a pool FAILS, the room gets two minutes of quiet. */
export const POOL_COOLDOWN_MS = 120_000;
export const POOL_MAX_PER_WINDOW = 3;
export const POOL_RATE_WINDOW_MS = 10 * 60_000;
export const POOL_MIN_CHIP = 10;
/** Halo is Plus-only, so a Halo pool needs a Plus opener (spec Part 3 §3). */
export const POOL_PLUS_ONLY_TYPES = ['halo'];

export function poolTarget(giftType: string): number {
  return GIFT_PRICE_BY_TYPE[giftType] ?? 0;
}

export class PoolError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

// ─── Serialization ────────────────────────────────────────────────────────

export interface PoolContributor {
  userId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  threads: number;
}

export interface SerializedPool {
  id: string;
  streamId: string;
  creatorId: string;
  giftType: string;
  target: number;
  raised: number;
  status: string;
  sendPartial: boolean;
  expiresAt: string;
  createdAt: string;
  openerId: string;
  opener: PoolContributor | null;
  contributors: PoolContributor[];
  clubName: string | null;
}

/** Sum a pool's contributions per fan (multiple chips per person allowed). */
function totalsByUser(contributions: Array<{ userId: string; threads: number }>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const c of contributions) totals.set(c.userId, (totals.get(c.userId) || 0) + c.threads);
  return totals;
}

/**
 * Fan clubs have no name column, so the club reads as the creator's — which
 * is also how the room says it out loud ("Amira's club sent a Crown").
 */
function clubNameFor(displayName?: string | null, username?: string | null): string | null {
  const who = displayName || username;
  return who ? `${who}’s club` : null;
}

async function serialize(poolId: string): Promise<SerializedPool | null> {
  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    include: { contributions: { select: { userId: true, threads: true } } },
  });
  if (!pool) return null;

  const totals = totalsByUser(pool.contributions);
  const ids = [...new Set([...totals.keys(), pool.openerId])];
  const [users, creator] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    }),
    prisma.creatorProfile.findUnique({
      where: { id: pool.creatorId },
      select: { user: { select: { displayName: true, username: true } } },
    }),
  ]);
  const shown = await closedAsDeleted();
  const userMap = new Map(users.map((u) => [u.id, shown(u)]));
  const row = (userId: string, threads: number): PoolContributor => {
    const u = userMap.get(userId);
    return {
      userId,
      username: u?.username ?? null,
      displayName: u?.displayName ?? null,
      avatarUrl: u?.avatarUrl ?? null,
      threads,
    };
  };

  return {
    id: pool.id,
    streamId: pool.streamId,
    creatorId: pool.creatorId,
    giftType: pool.giftType,
    target: pool.target,
    raised: pool.raised,
    status: pool.status,
    sendPartial: pool.sendPartial,
    expiresAt: pool.expiresAt.toISOString(),
    createdAt: pool.createdAt.toISOString(),
    openerId: pool.openerId,
    opener: row(pool.openerId, totals.get(pool.openerId) || 0),
    contributors: [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([userId, threads]) => row(userId, threads)),
    clubName: clubNameFor(creator?.user?.displayName, creator?.user?.username),
  };
}

async function emitToStream(streamId: string, event: string, payload: unknown) {
  try {
    const { io } = await import('../index');
    io.to(`stream:${streamId}`).emit(event, payload);
  } catch (err: any) {
    logger.warn(`Pool socket emit failed (${event}): ${err?.message || err}`);
  }
}

// ─── The 1-second tick ────────────────────────────────────────────────────
//
// One interval per OPEN pool (there are never many — one per live room at
// most). Scheduled when the pool opens and re-scheduled on boot, because a
// deploy mid-pool must not strand escrowed Threads.

const timers = new Map<string, NodeJS.Timeout>();

function clearTick(poolId: string) {
  const t = timers.get(poolId);
  if (t) {
    clearInterval(t);
    timers.delete(poolId);
  }
}

export function scheduleTick(poolId: string, expiresAt: Date) {
  clearTick(poolId);
  const timer = setInterval(() => {
    if (Date.now() < expiresAt.getTime()) return;
    clearTick(poolId);
    resolveExpiredPool(poolId).catch((err) =>
      logger.error(`Pool expiry failed (${poolId}): ${err?.message || err}`),
    );
  }, 1_000);
  // Never hold the process open for a pool.
  if (typeof timer.unref === 'function') timer.unref();
  timers.set(poolId, timer);
}

/** Pools that survived a restart: resolve the dead ones, re-arm the live ones. */
export async function recoverOpenPools(): Promise<number> {
  try {
    const open = await prisma.giftPool.findMany({
      where: { status: 'OPEN' },
      select: { id: true, expiresAt: true },
      take: 200,
    });
    for (const pool of open) {
      if (pool.expiresAt.getTime() <= Date.now()) {
        await resolveExpiredPool(pool.id).catch((err) =>
          logger.error(`Pool recovery resolve failed (${pool.id}): ${err?.message || err}`),
        );
      } else {
        scheduleTick(pool.id, pool.expiresAt);
      }
    }
    if (open.length) logger.info(`Recovered ${open.length} open gift pool(s)`);
    return open.length;
  } catch (err: any) {
    logger.error(`Pool recovery failed: ${err?.message || err}`);
    return 0;
  }
}

// ─── Open ─────────────────────────────────────────────────────────────────

export interface OpenPoolInput {
  openerId: string;
  streamId: string;
  giftType: string;
  sendPartial?: boolean;
  /** The opener's own id for this press. A repeat of it gets the first pool back. */
  attemptId?: string;
}

const notReady = () => new PoolError(400, 'This creator can’t receive gifts yet.', 'CREATOR_NOT_READY');

const attemptReused = () => new PoolError(409, 'That try was already used for something else.', 'ATTEMPT_REUSED');

/**
 * One press, one result. `first` looks up what this attempt already did. It is
 * asked before any rule, because the pool may have filled or closed since, and
 * again when `run` fails: a copy sent at the same moment may have won.
 */
async function once<T extends object>(
  attemptId: string | undefined,
  first: (attemptId: string) => Promise<T | null>,
  run: () => Promise<T>,
): Promise<T & { duplicate?: true }> {
  const before = attemptId ? await first(attemptId) : null;
  if (before) return { ...before, duplicate: true };
  try {
    return await run();
  } catch (err) {
    const twin = attemptId ? await first(attemptId) : null;
    if (twin) return { ...twin, duplicate: true };
    throw err;
  }
}

export async function openPool(input: OpenPoolInput): Promise<SerializedPool & { duplicate?: true }> {
  return once(
    input.attemptId,
    async (attemptId) => {
      const pool = await prisma.giftPool.findUnique({
        where: { openerId_attemptId: { openerId: input.openerId, attemptId } },
        select: { id: true, streamId: true, giftType: true, sendPartial: true },
      });
      if (!pool) return null;
      if (pool.streamId !== input.streamId || pool.giftType !== input.giftType || pool.sendPartial !== !!input.sendPartial) {
        throw attemptReused();
      }
      return serialize(pool.id);
    },
    () => startPool(input),
  );
}

async function startPool(input: OpenPoolInput): Promise<SerializedPool> {
  const target = poolTarget(input.giftType);
  if (!(POOL_GIFT_TYPES as readonly string[]).includes(input.giftType) || !target) {
    throw new PoolError(400, 'Pools are for Crown, Halo and Diamond.', 'POOL_GIFT_INVALID');
  }

  const stream = await prisma.stream.findUnique({
    where: { id: input.streamId },
    select: { id: true, status: true, creatorId: true },
  });
  if (!stream || stream.status !== 'LIVE' || (await closedCreatorIds()).has(stream.creatorId)) {
    throw new PoolError(400, 'Stream not found or not live', 'STREAM_NOT_LIVE');
  }

  const creator = await prisma.creatorProfile.findUnique({
    where: { id: stream.creatorId },
    select: { id: true, userId: true },
  });
  if (!creator) throw new PoolError(400, 'This creator can’t receive gifts yet.', 'CREATOR_NOT_READY');

  // The creator cannot pool for themselves — self-gifting is rejected on
  // every rail, and a pool is just a gift with extra steps.
  if (creator.userId === input.openerId) {
    throw new PoolError(400, 'You can’t gift yourself.', 'SELF_GIFT');
  }
  if (!(await mayGetGifts(creator.userId))) throw notReady(); // nobody is told why

  const member = await prisma.fanClubMember.findUnique({
    where: { creatorId_userId: { creatorId: creator.id, userId: input.openerId } },
    select: { id: true },
  });
  if (!member) {
    throw new PoolError(403, 'Join the club to start a pool.', 'CLUB_REQUIRED');
  }

  // Halo is a Plus gift, so a Halo pool needs a Plus opener. The gift is sent
  // in the club's name, so only the opener's entitlement is checked.
  if (POOL_PLUS_ONLY_TYPES.includes(input.giftType) && !(await isPlus(input.openerId))) {
    throw new PoolError(403, 'Halo is a Plus gift.', 'PLUS_REQUIRED');
  }

  const now = new Date();

  const pool = await prisma.$transaction(async (tx) => {
    // One at a time per room, so several people tapping at once open one pool.
    await lockKey(tx, `pool-open:${stream.id}`);
    const existing = await tx.giftPool.findFirst({
      where: { streamId: stream.id, status: 'OPEN', expiresAt: { gt: now } },
      select: { id: true },
    });
    if (existing) {
      throw new PoolError(409, 'There’s already a pool going.', 'POOL_ALREADY_OPEN', { poolId: existing.id });
    }

    // 120 s of quiet after a pool fell short (measured from when it ran out).
    const lastFailed = await tx.giftPool.findFirst({
      where: { streamId: stream.id, status: 'REFUNDED' },
      orderBy: { expiresAt: 'desc' },
      select: { expiresAt: true },
    });
    if (lastFailed) {
      const readyAt = lastFailed.expiresAt.getTime() + POOL_COOLDOWN_MS;
      if (readyAt > now.getTime()) {
        throw new PoolError(429, 'Try again in a moment.', 'POOL_COOLDOWN', {
          retryAfterMs: readyAt - now.getTime(),
          retryAt: new Date(readyAt).toISOString(),
        });
      }
    }

    const recent = await tx.giftPool.count({
      where: { streamId: stream.id, createdAt: { gte: new Date(now.getTime() - POOL_RATE_WINDOW_MS) } },
    });
    if (recent >= POOL_MAX_PER_WINDOW) {
      throw new PoolError(429, 'That’s enough pools for now.', 'POOL_RATE_LIMIT');
    }

    return tx.giftPool.create({
      data: {
        streamId: stream.id,
        creatorId: creator.id,
        openerId: input.openerId,
        giftType: input.giftType,
        target,
        sendPartial: !!input.sendPartial,
        expiresAt: new Date(now.getTime() + POOL_WINDOW_MS),
        attemptId: input.attemptId ?? null,
      },
    });
  });

  scheduleTick(pool.id, pool.expiresAt);

  const payload = (await serialize(pool.id))!;
  await emitToStream(stream.id, 'pool:opened', { pool: payload });
  logger.info(`Pool opened: ${pool.id} ${input.giftType} (${target}) stream=${stream.id} opener=${input.openerId}`);
  return payload;
}

// ─── Chip in ──────────────────────────────────────────────────────────────

export interface ChipResult {
  pool: SerializedPool;
  balance: number;
  contributed: number;
  fired: boolean;
  /** This attempt had already gone through. Nothing new was charged. */
  duplicate?: true;
}

export async function chipIn(poolId: string, userId: string, threads: number, attemptId?: string): Promise<ChipResult> {
  return once(
    attemptId,
    async (id) => {
      const chip = await prisma.giftPoolContribution.findUnique({
        where: { userId_attemptId: { userId, attemptId: id } },
        select: { poolId: true, threads: true, requested: true },
      });
      if (!chip) return null;
      if (chip.poolId !== poolId || chip.requested !== threads) throw attemptReused();
      const [pool, me] = await Promise.all([
        serialize(poolId),
        prisma.user.findUnique({ where: { id: userId }, select: { threadBalance: true } }),
      ]);
      return { pool: pool!, balance: me?.threadBalance ?? 0, contributed: chip.threads, fired: pool!.status === 'FIRED' };
    },
    () => takeChip(poolId, userId, threads, attemptId),
  );
}

async function takeChip(poolId: string, userId: string, threads: number, attemptId?: string): Promise<ChipResult> {
  if (!Number.isInteger(threads) || threads < POOL_MIN_CHIP) {
    throw new PoolError(400, `Chip in at least ${POOL_MIN_CHIP} Threads.`, 'MIN_CHIP', {
      min: POOL_MIN_CHIP,
    });
  }

  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    select: { id: true, streamId: true, creatorId: true, status: true, expiresAt: true, target: true, raised: true },
  });
  if (!pool) throw new PoolError(404, 'Pool not found', 'POOL_NOT_FOUND');
  if (pool.status !== 'OPEN' || pool.expiresAt.getTime() <= Date.now()) {
    throw new PoolError(409, 'That pool already closed.', 'POOL_CLOSED');
  }

  const creator = await prisma.creatorProfile.findUnique({
    where: { id: pool.creatorId },
    select: { id: true, userId: true },
  });
  if (!creator) throw new PoolError(400, 'This creator can’t receive gifts yet.', 'CREATOR_NOT_READY');
  if (creator.userId === userId) {
    throw new PoolError(400, 'You can’t gift yourself.', 'SELF_GIFT');
  }

  const member = await prisma.fanClubMember.findUnique({
    where: { creatorId_userId: { creatorId: creator.id, userId } },
    select: { id: true },
  });
  if (!member) throw new PoolError(403, 'Join the club to chip in.', 'CLUB_REQUIRED');

  const blocked = await getBlockedUserIds(userId);
  if (blocked.has(creator.userId)) {
    throw new PoolError(403, 'You can’t gift this creator.', 'BLOCKED');
  }

  // Money: the clamp, the debit and the escrow all inside one Serializable
  // transaction — the same shape /api/threads/gift uses, so two fans racing
  // for the last 40 Threads can never overfill the pool or overdraft.
  const { contributed, raised, balance } = await serializable(
    async (tx) => {
      if (!(await mayGetGifts(creator.userId, tx))) throw notReady();
      if (await isClosedNow(userId, tx)) throw accountClosed();
      const fresh = await tx.giftPool.findUnique({
        where: { id: poolId },
        select: { status: true, raised: true, target: true, expiresAt: true },
      });
      if (!fresh || fresh.status !== 'OPEN' || fresh.expiresAt.getTime() <= Date.now()) {
        throw new PoolError(409, 'That pool already closed.', 'POOL_CLOSED');
      }
      const remaining = fresh.target - fresh.raised;
      if (remaining <= 0) throw new PoolError(409, 'That pool is already full.', 'POOL_FULL');

      // The server clamps: the client shows "+190 finishes it" but must never
      // be trusted to stop at the target.
      const amount = Math.min(threads, remaining);

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { threadBalance: true },
      });
      if (!user) throw new PoolError(404, 'User not found', 'USER_NOT_FOUND');
      if (user.threadBalance < amount) {
        throw new PoolError(402, `You need ${amount - user.threadBalance} more Threads.`, 'INSUFFICIENT_THREADS', {
          balance: user.threadBalance,
          needed: amount,
        });
      }

      // Read the balance back from the write rather than subtracting from the
      // pre-read: the row is the truth, and this is the number the client
      // paints on the Threads pill.
      const debited = await tx.user.update({
        where: { id: userId },
        data: { threadBalance: { decrement: amount } },
        select: { threadBalance: true },
      });
      await tx.giftPoolContribution.create({ data: { poolId, userId, threads: amount, attemptId: attemptId ?? null, requested: threads } });
      const updated = await tx.giftPool.update({
        where: { id: poolId },
        data: { raised: { increment: amount } },
        select: { raised: true },
      });

      return { contributed: amount, raised: updated.raised, balance: debited.threadBalance };
    },
  );

  // Fires IMMEDIATELY on reaching the target — never waits for 0:00.
  if (raised >= pool.target) {
    clearTick(poolId);
    const now = (await firePool(poolId, 'full')) ?? (await serialize(poolId))!;
    if (now.status === 'CLOSED') {
      // Refunded instead of sent, so the chip is back already.
      const me = await prisma.user.findUnique({ where: { id: userId }, select: { threadBalance: true } });
      return { pool: now, balance: me?.threadBalance ?? balance, contributed: 0, fired: false };
    }
    return { pool: now, balance, contributed, fired: true };
  }

  const payload = (await serialize(poolId))!;
  await emitToStream(pool.streamId, 'pool:progress', { pool: payload });
  return { pool: payload, balance, contributed, fired: false };
}


// ─── Settling chips ───────────────────────────────────────────────────────
//
// Fire and refund run Read Committed: each claims the pool row first, and must
// then see everything that committed before it, chips and refunds of the
// contributors' own payments alike.

/** Hold every contributor's money still; returns who has spent Threads that were later refunded. */
async function lockContributors(tx: Tx, userIds: string[]): Promise<string[]> {
  for (const userId of [...userIds].sort()) await lockKey(tx, buyerLock(userId));
  return (await withUnpaidThreads(tx, userIds)).sort();
}

// ─── Fire ─────────────────────────────────────────────────────────────────

/**
 * Largest-remainder split so per-fan allocations sum EXACTLY to `total`.
 * Only used by "send what we raise" — a full pool already sums to target.
 */
export function allocateProRata(totals: Map<string, number>, total: number): Map<string, number> {
  const raised = [...totals.values()].reduce((a, b) => a + b, 0);
  const out = new Map<string, number>();
  if (raised <= 0 || total <= 0) {
    for (const userId of totals.keys()) out.set(userId, 0);
    return out;
  }
  if (total >= raised) {
    for (const [userId, threads] of totals) out.set(userId, threads);
    return out;
  }

  const remainders: Array<{ userId: string; frac: number }> = [];
  let assigned = 0;
  for (const [userId, threads] of totals) {
    const exact = (threads * total) / raised;
    const floor = Math.floor(exact);
    out.set(userId, floor);
    assigned += floor;
    remainders.push({ userId, frac: exact - floor });
  }
  remainders.sort((a, b) => b.frac - a.frac);
  let leftover = total - assigned;
  for (const r of remainders) {
    if (leftover <= 0) break;
    out.set(r.userId, (out.get(r.userId) || 0) + 1);
    leftover--;
  }
  return out;
}

/**
 * Target reached (or "send what we raise" on a short pool): write one Gift
 * row per contributor, credit the creator once, refund any remainder.
 */
async function firePool(poolId: string, mode: 'full' | 'partial'): Promise<SerializedPool | null> {
  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    include: { contributions: { select: { userId: true, threads: true } } },
  });
  if (!pool || pool.status !== 'OPEN') return null;

  const totals = totalsByUser(pool.contributions);
  if (totals.size === 0) return null;

  const creator = await prisma.creatorProfile.findUnique({
    where: { id: pool.creatorId },
    select: {
      id: true,
      userId: true,
      doubleImpactDay: true,
      doubleImpactHour: true,
      doubleImpactTz: true,
    },
  });
  if (!creator) return null;

  // Double Impact rides each contributor's OWN entitlement (score only —
  // `threads` is the payout number and is never doubled).
  const multipliers = new Map<string, number>();
  for (const userId of totals.keys()) {
    multipliers.set(userId, await scoreMultiplierFor(userId, creator));
  }

  const fired = await retrying(async (tx) => {
    // Claim the pool FIRST, then count the chips. A chip writes this same row,
    // so one landing right now either is counted here or finds the pool closed.
    const claimed = await tx.giftPool.updateMany({
      where: { id: poolId, status: 'OPEN' },
      data: { status: 'FIRED' },
    });
    if (claimed.count === 0) return null;
    // They may have said they are under 18 while the pool was filling.
    if (!(await mayGetGifts(creator.userId, tx))) throw notReady();
    const chips = await tx.giftPoolContribution.findMany({
      where: { poolId },
      select: { userId: true, threads: true },
    });
    const chipped = totalsByUser(chips);
    const unpaid = await lockContributors(tx, [...chipped.keys()]);

    // What are we actually sending? A full pool sends its target gift; a
    // partial one converts to the largest gift the room could afford.
    let giftType = pool.giftType;
    let giftTotal = pool.target;
    if (mode === 'partial') {
      const best = largestGiftWithin([...chipped.values()].reduce((a, b) => a + b, 0));
      if (!best) throw new PoolError(409, 'Nothing to send', 'POOL_TOO_SMALL');
      giftType = best.giftType;
      giftTotal = best.threads;
    }

    // Same withdrawal hold as any other gift.
    const holdUntil = new Date(Date.now() + env.LIVE_HOLD_DAYS * 24 * 60 * 60 * 1000);
    const giftIds: string[] = [];
    for (const [userId, threads] of allocateProRata(chipped, giftTotal)) {
      if (threads > 0) {
        const gift = await tx.gift.create({
          data: {
            streamId: pool.streamId,
            creatorId: pool.creatorId,
            senderId: userId,
            giftType,
            threads,
            quantity: 1,
            surface: 'live',
            poolId: pool.id,
            scoreMultiplier: multipliers.get(userId) ?? (await scoreMultiplierFor(userId, creator)),
            holdUntil,
          },
          select: { id: true },
        });
        giftIds.push(gift.id);
      }

      // Anything they chipped above their allocation goes back.
      const refund = (chipped.get(userId) || 0) - threads;
      if (refund > 0) await returnThreads(tx, userId, refund);
    }
    for (const userId of unpaid) await flagGiftedShortfall(tx, userId);

    await tx.creatorProfile.update({
      where: { id: pool.creatorId },
      data: { threadBalance: { increment: giftTotal } },
    });
    return { giftType, giftTotal, giftIds };
  }, 'ReadCommitted').catch(async (err: any) => {
    if (err instanceof PoolError && err.code === 'CREATOR_NOT_READY') {
      await refundPool(poolId, 'CLOSED');
      return null;
    }
    // Below the cheapest gift — caller refunds instead.
    if (err instanceof PoolError && err.code === 'POOL_TOO_SMALL') return null;
    throw err;
  });
  if (!fired) return null;
  const { giftType, giftTotal, giftIds } = fired;

  clearTick(poolId);

  const payload = (await serialize(poolId))!;
  const top = payload.contributors[0];

  // Keep the moment in chat history (the gift route does the same).
  const chatMsg = await prisma.chatMessage
    .create({
      data: {
        streamId: pool.streamId,
        userId: top.userId,
        type: 'GIFT',
        content: `${payload.clubName || 'The club'} sent ${giftType} (${giftTotal} threads, ${payload.contributors.length} fans)`,
      },
      select: { id: true },
    })
    .catch(() => null);

  const [senderTier, senderFlair, lifetime] = await Promise.all([
    getSubscriptionBadge(top.userId, pool.creatorId).catch(() => null),
    getViewerFlair(top.userId, pool.creatorId).catch(() => ({ level: 0, club: true, plus: false })),
    prisma.gift
      .aggregate({ where: { creatorId: pool.creatorId }, _sum: { threads: true } })
      .then((a) => a._sum.threads || 0)
      .catch(() => 0),
  ]);

  // ONE gift-received for the room, attributed to the biggest contributor,
  // carrying the pool so the effects engine can draw the club banner.
  const giftPayload = {
    id: chatMsg?.id || giftIds[0] || pool.id,
    type: 'gift',
    streamId: pool.streamId,
    sender: top.displayName,
    senderUsername: top.username,
    senderAvatar: top.avatarUrl,
    senderTier,
    senderClub: senderFlair.club,
    senderLevel: senderFlair.level,
    senderPlus: senderFlair.plus,
    giftType,
    threads: giftTotal,
    quantity: 1,
    scoreMultiplier: multipliers.get(top.userId) || 1,
    surface: 'live',
    message: null as string | null,
    creatorUserId: creator.userId,
    firstGiftForCreator: lifetime === giftTotal,
    firstDollarForCreator: lifetime >= 210 && lifetime - giftTotal < 210,
    // Additive: everything the club banner needs.
    pool: {
      id: pool.id,
      giftType,
      target: pool.target,
      raised: pool.raised,
      partial: mode === 'partial',
      contributors: payload.contributors,
      clubName: payload.clubName,
      openerId: pool.openerId,
    },
    // Intensity hint: a pool with 3+ fans hits one rung harder.
    poolBoost: payload.contributors.length >= 3,
  };

  await emitToStream(pool.streamId, 'gift-received', giftPayload);
  await emitToStream(pool.streamId, 'pool:fired', {
    pool: payload,
    giftType,
    threads: giftTotal,
    partial: mode === 'partial',
    poolBoost: giftPayload.poolBoost,
  });

  notifyGiftReceived(
    creator.userId,
    payload.clubName || top.displayName || 'The club',
    giftType,
    giftTotal,
  ).catch(() => {});

  logger.info(
    `Pool fired: ${pool.id} ${giftType} ${giftTotal} threads from ${payload.contributors.length} fans (${mode})`,
  );
  return payload;
}

// ─── Refund ───────────────────────────────────────────────────────────────

async function refundPool(poolId: string, status: 'REFUNDED' | 'CLOSED'): Promise<SerializedPool | null> {
  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    select: { id: true, streamId: true, status: true },
  });
  if (!pool || pool.status !== 'OPEN') return null;

  const totals = await retrying(async (tx) => {
    // Claim first, count second — see firePool.
    const claimed = await tx.giftPool.updateMany({
      where: { id: poolId, status: 'OPEN' },
      data: { status },
    });
    if (claimed.count === 0) return null;
    const chips = await tx.giftPoolContribution.findMany({
      where: { poolId },
      select: { userId: true, threads: true },
    });
    // Every Thread back, in one transaction — the refund promise printed
    // under the chip CTA is a money guarantee, not a best effort.
    // The one exception: Threads whose payment was refunded meanwhile.
    const owed = totalsByUser(chips);
    const unpaid = await lockContributors(tx, [...owed.keys()]);
    for (const [userId, threads] of owed) {
      if (threads > 0) await returnThreads(tx, userId, threads);
    }
    for (const userId of unpaid) await flagGiftedShortfall(tx, userId);
    return owed;
  }, 'ReadCommitted');
  if (!totals) return null;

  clearTick(poolId);

  const refundedThreads = [...totals.values()].reduce((a, b) => a + b, 0);
  const payload = (await serialize(poolId))!;
  await emitToStream(pool.streamId, 'pool:refunded', {
    poolId: pool.id,
    refundedThreads,
    contributorCount: totals.size,
    status,
    pool: payload,
  });
  logger.info(`Pool ${status.toLowerCase()}: ${pool.id} — ${refundedThreads} threads to ${totals.size} fan(s)`);
  return payload;
}

/** The 0:00 outcome: convert if the opener asked for it, else refund in full. */
export async function resolveExpiredPool(poolId: string): Promise<SerializedPool | null> {
  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    select: { status: true, sendPartial: true, raised: true },
  });
  if (!pool || pool.status !== 'OPEN') return null;

  if (pool.sendPartial && pool.raised > 0 && largestGiftWithin(pool.raised)) {
    const fired = await firePool(poolId, 'partial');
    if (fired) return fired;
  }
  return refundPool(poolId, 'REFUNDED');
}

/** Creator or opener pulls the plug: full refund, no cooldown penalty. */
export async function closePool(poolId: string, userId: string, role?: string): Promise<SerializedPool> {
  const pool = await prisma.giftPool.findUnique({
    where: { id: poolId },
    select: { id: true, status: true, openerId: true, creatorId: true },
  });
  if (!pool) throw new PoolError(404, 'Pool not found', 'POOL_NOT_FOUND');
  if (pool.status !== 'OPEN') throw new PoolError(409, 'That pool already closed.', 'POOL_CLOSED');

  const creator = await prisma.creatorProfile.findUnique({
    where: { id: pool.creatorId },
    select: { userId: true },
  });
  const allowed =
    pool.openerId === userId ||
    creator?.userId === userId ||
    role === 'ADMIN' ||
    role === 'MODERATOR';
  if (!allowed) throw new PoolError(403, 'Only the creator or the opener can close a pool.', 'NOT_ALLOWED');

  const payload = await refundPool(poolId, 'CLOSED');
  return payload ?? (await serialize(poolId))!;
}

/** The OPEN pool for a room, or null. */
export async function getActivePool(streamId: string): Promise<SerializedPool | null> {
  const pool = await prisma.giftPool.findFirst({
    where: { streamId, status: 'OPEN', expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, creatorId: true },
  });
  if (!pool || (await closedCreatorIds()).has(pool.creatorId)) return null;
  return serialize(pool.id);
}

export { serialize as serializePool };
