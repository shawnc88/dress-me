import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { getSubscriptionBadge } from '../services/streaming/chat';
import { threadsToCents } from '../utils/revenue';
import { getViewerFlair } from '../services/viewerFlair';
import { AppError } from '../middleware/error';
import { getBlockedUserIds } from '../utils/moderation';
import { assertNotBlocked, canWatchStream } from './streams';

export const engagementRouter = Router();

/** A viewer who has not pinged for this long is no longer in the room. */
const STALE_MS = 45_000;
const MAX_PEOPLE = 30;

// ─── VIEWER PRESENCE ─────────────────────────────────────────────

// POST /api/engagement/:streamId/join — Viewer joins stream
engagementRouter.post('/:streamId/join', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.streamId;

    const userId = req.user?.userId || null;
    if (userId) {
      const target = await prisma.stream.findUnique({
        where: { id: streamId },
        select: { creator: { select: { userId: true } } },
      });
      if (target) await assertNotBlocked(req.user, target.creator.userId);
    }
    const guestToken = !userId ? `guest_${Date.now()}_${Math.random().toString(36).slice(2)}` : null;

    const session = await prisma.viewerSession.create({
      data: {
        streamId,
        userId,
        guestToken,
        isActive: true,
        lastSeenAt: new Date(),
      },
    });

    // Update stream viewer count
    await prisma.stream.update({
      where: { id: streamId },
      data: { viewerCount: { increment: 1 } },
    }).catch(() => {});

    // Track engagement event + emit realtime viewer:joined to creator's stream room
    if (userId) {
      const [stream, user] = await Promise.all([
        prisma.stream.findUnique({ where: { id: streamId }, select: { creatorId: true } }),
        prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true },
        }),
      ]);
      if (stream) {
        await prisma.feedEvent.create({
          data: { userId, creatorId: stream.creatorId, streamId, event: 'view_join' },
        }).catch(() => {});
      }
      // A hidden account comes in quietly, and nobody is told about someone
      // they blocked (or who blocked them).
      if (user && !user.hiddenFromPublic) {
        const { hiddenFromPublic: _hidden, ...publicUser } = user;
        const blocked = await getBlockedUserIds(userId);
        // Tier-aware entrance effects: a VIP/Inner Circle viewer gets a
        // flashier arrival. Additive fields — existing clients ignore them.
        const [tier, flair] = await Promise.all([
          stream ? getSubscriptionBadge(userId, stream.creatorId) : null,
          stream ? getViewerFlair(userId, stream.creatorId) : { level: 0, club: false, plus: false },
        ]);
        const io = req.app.locals.io;
        io?.to(`stream:${streamId}`).except([...blocked].map((id) => `user:${id}`)).emit('viewer:joined', {
          streamId,
          user: publicUser,
          tier, // 'SUPPORTER' | 'VIP' | 'INNER_CIRCLE' | null
          level: flair.level, // wealth level 0..5 — big spenders arrive as an event
          club: flair.club,
          plus: flair.plus, // Plus members get the gold entrance flourish
          at: new Date().toISOString(),
        });
      }
    } else {
      // Guest viewer — emit anonymized notification so creator still sees activity
      const io = req.app.locals.io;
      io?.to(`stream:${streamId}`).emit('viewer:joined', {
        streamId,
        user: { id: null, username: 'guest', displayName: 'A viewer', avatarUrl: null },
        at: new Date().toISOString(),
        isGuest: true,
      });
    }

    res.json({ sessionId: session.id, guestToken: session.guestToken });
  } catch (err) {
    next(err);
  }
});

/**
 * The caller's own session in this room. A signed-in person's session answers
 * only to them; a guest's answers to whoever holds its id (only they were given it).
 */
async function ownSession(req: Request) {
  const { sessionId } = z.object({ sessionId: z.string() }).parse(req.body);
  const session = await prisma.viewerSession.findUnique({ where: { id: sessionId } });
  if (!session || session.streamId !== req.params.streamId) throw new AppError(404, 'Session not found');
  if (session.userId && session.userId !== req.user?.userId) throw new AppError(403, 'Not your session');
  return session;
}

// POST /api/engagement/:streamId/ping — Heartbeat (every 15-20s)
engagementRouter.post('/:streamId/ping', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await ownSession(req);
    // A phone that slept comes back into the count. Someone who left does not:
    // only `leave` sets leftAt.
    await prisma.viewerSession.updateMany({
      where: { id: session.id, leftAt: null },
      data: { lastSeenAt: new Date(), isActive: true },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/engagement/:streamId/leave — Viewer leaves
engagementRouter.post('/:streamId/leave', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await ownSession(req);
    // Only the call that actually ends the session takes one off the count.
    const ended = await prisma.viewerSession.updateMany({
      where: { id: session.id, isActive: true },
      data: { isActive: false, leftAt: new Date() },
    });
    if (ended.count === 0) {
      // Already out of the count (stale, or left before): just close it.
      await prisma.viewerSession.updateMany({ where: { id: session.id, leftAt: null }, data: { leftAt: new Date() } });
      return res.json({ ok: true });
    }

    await prisma.stream.updateMany({
      where: { id: req.params.streamId, viewerCount: { gt: 0 } },
      data: { viewerCount: { decrement: 1 } },
    }).catch(() => {});

    // Emit viewer:left so creator's UI can update
    if (session.userId) {
      const io = req.app.locals.io;
      io?.to(`stream:${req.params.streamId}`).emit('viewer:left', {
        streamId: req.params.streamId,
        userId: session.userId,
        at: new Date().toISOString(),
      });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/engagement/:streamId/people — who is in the room right now.
//   { people: [{ id, username, displayName, avatarUrl }], total, guests }
// `people` is in order of arrival, max 30, never the host, a hidden account or
// anyone blocked either way; `total` is the full number of them. Names and
// faces go to signed-in viewers only: a visitor gets `people: []`.
engagementRouter.get('/:streamId/people', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.streamId;
    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      select: { streamType: true, creatorId: true, creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);
    if (!(await canWatchStream(req.user, stream))) throw new AppError(403, 'Members only');

    const sessions = await prisma.viewerSession.findMany({
      where: { streamId, isActive: true, lastSeenAt: { gte: new Date(Date.now() - STALE_MS) } },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
    });
    const guests = sessions.filter((s) => !s.userId).length;
    const blocked = await getBlockedUserIds(req.user?.userId);
    const ids = [...new Set(sessions.flatMap((s) => s.userId ?? []))].filter(
      (id) => id !== stream.creator.userId && !blocked.has(id),
    );
    const users = ids.length
      ? await prisma.user.findMany({
          where: { id: { in: ids }, hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } },
          select: { id: true, username: true, displayName: true, avatarUrl: true },
        })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const people = req.user ? ids.flatMap((id) => byId.get(id) ?? []).slice(0, MAX_PEOPLE) : [];
    res.set('Cache-Control', 'private, no-store');
    res.json({ people, total: users.length, guests });
  } catch (err) {
    next(err);
  }
});

// GET /api/engagement/:streamId/viewer-count — Live viewer count
engagementRouter.get('/:streamId/viewer-count', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Clean up stale sessions (lastSeenAt > 45 seconds ago)
    const staleThreshold = new Date(Date.now() - STALE_MS);
    await prisma.viewerSession.updateMany({
      where: {
        streamId: req.params.streamId,
        isActive: true,
        lastSeenAt: { lt: staleThreshold },
      },
      // leftAt stays empty: they may still ping their way back.
      data: { isActive: false },
    });

    const count = await prisma.viewerSession.count({
      where: { streamId: req.params.streamId, isActive: true },
    });

    // Sync stream.viewerCount
    await prisma.stream.update({
      where: { id: req.params.streamId },
      data: { viewerCount: count },
    }).catch(() => {});

    // Update peak viewers
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.streamId },
      select: { peakViewers: true },
    });
    if (stream && count > stream.peakViewers) {
      await prisma.stream.update({
        where: { id: req.params.streamId },
        data: { peakViewers: count },
      }).catch(() => {});
    }

    res.json({ count });
  } catch (err) {
    next(err);
  }
});

// ─── HEART TAPS (TikTok/Instagram-style floating hearts) ─────────

/**
 * Rate limit heart taps per user per stream so clients can't flood the
 * bus with thousands of events. Local optimistic hearts still fire
 * instantly on the tapping client — this only caps the broadcast.
 */
const TAP_WINDOW_MS = 2_000;
const TAP_MAX_PER_WINDOW = 15;
const tapRateMap = new Map<string, { count: number; resetAt: number }>();

function heartTapAllowed(key: string): boolean {
  const now = Date.now();
  const entry = tapRateMap.get(key);
  if (!entry || now > entry.resetAt) {
    tapRateMap.set(key, { count: 1, resetAt: now + TAP_WINDOW_MS });
    return true;
  }
  if (entry.count >= TAP_MAX_PER_WINDOW) return false;
  entry.count++;
  return true;
}

// Cleanup expired rate entries every 30s
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tapRateMap) if (now > v.resetAt) tapRateMap.delete(k);
}, 30_000);

// POST /api/engagement/:streamId/heart-tap — TikTok-style like tap
engagementRouter.post('/:streamId/heart-tap', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.streamId;
    const userId = req.user!.userId;
    const rateKey = `${streamId}:${userId}`;

    if (!heartTapAllowed(rateKey)) {
      return res.status(204).end(); // swallow silently — client already showed local heart
    }

    const io = req.app.locals.io;
    io?.to(`stream:${streamId}`).emit('heart:tapped', {
      streamId,
      userId,
      at: Date.now(),
    });

    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ─── LIVE ENGAGEMENT TRACKING ────────────────────────────────────

const engagementEventSchema = z.object({
  type: z.enum([
    'like', 'comment', 'gift_sent', 'follow_creator',
    'share_stream', 'tier_click', 'tier_subscribe',
  ]),
  value: z.number().optional(),
});

// POST /api/engagement/:streamId/event — Track engagement event
engagementRouter.post('/:streamId/event', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { type, value } = engagementEventSchema.parse(req.body);
    const streamId = req.params.streamId;

    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      select: { creatorId: true },
    });
    if (!stream) return res.status(404).json({ error: 'Stream not found' });

    await prisma.feedEvent.create({
      data: {
        userId: req.user!.userId,
        creatorId: stream.creatorId,
        streamId,
        event: type,
        meta: value !== undefined ? { value } : undefined,
      },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/engagement/:streamId/metrics — Live stream metrics
engagementRouter.get('/:streamId/metrics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.streamId;

    const [stream, viewerCount, events, giftAgg] = await Promise.all([
      prisma.stream.findUnique({
        where: { id: streamId },
        select: { viewerCount: true, peakViewers: true, creatorId: true },
      }),
      prisma.viewerSession.count({ where: { streamId, isActive: true } }),
      prisma.feedEvent.groupBy({
        by: ['event'],
        where: { streamId },
        _count: true,
      }),
      prisma.gift.aggregate({
        where: { streamId },
        _sum: { threads: true },
        _count: true,
      }),
    ]);

    const eventMap = new Map(events.map((e) => [e.event, e._count]));

    const likes = eventMap.get('like') || 0;
    const comments = eventMap.get('comment') || 0;
    const shares = eventMap.get('share_stream') || 0;
    const follows = eventMap.get('follow_creator') || 0;
    const tierClicks = eventMap.get('tier_click') || 0;
    const tierSubs = eventMap.get('tier_subscribe') || 0;
    const giftCount = giftAgg._count || 0;
    const giftThreads = giftAgg._sum.threads || 0;

    const engagementScore =
      (viewerCount * 1) +
      (likes * 2) +
      (comments * 3) +
      (shares * 4) +
      (follows * 5) +
      (tierSubs * 10) +
      (giftThreads * 0.5);

    res.json({
      metrics: {
        currentViewers: viewerCount,
        peakViewers: stream?.peakViewers || 0,
        likes,
        comments,
        gifts: giftCount,
        giftThreads,
        shares,
        followConversions: follows,
        tierClicks,
        tierSubscriptions: tierSubs,
        engagementScore: Math.round(engagementScore),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─── CREATOR EARNINGS ────────────────────────────────────────────

// Gift threads pay out at the FULL 210:1 rate — no fee at gift time (the
// platform margin lives in the coin-pack spread). The old 20% haircut here
// made the dashboard disagree with what payouts actually owe.

// GET /api/engagement/earnings/:streamId — Per-stream earnings
engagementRouter.get('/earnings/:streamId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.streamId;

    // Verify stream belongs to this creator
    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      include: { creator: true },
    });
    if (!stream || stream.creator.userId !== req.user!.userId) {
      return res.status(403).json({ error: 'Not your stream' });
    }

    // Get gift revenue
    const gifts = await prisma.gift.findMany({
      where: { streamId },
      select: { id: true, giftType: true, threads: true, createdAt: true },
    });

    const giftCents = threadsToCents(gifts.reduce((sum, g) => sum + g.threads, 0));
    const grossCents = giftCents;
    const feeCents = 0;
    const netCents = giftCents;

    // Get stored revenue records (for tips, subscriptions, etc.)
    const storedRevenue = await prisma.streamRevenue.aggregate({
      where: { streamId },
      _sum: { grossAmountCents: true, platformFeeCents: true, creatorNetCents: true },
    });

    const totalGross = grossCents + (storedRevenue._sum.grossAmountCents || 0);
    const totalFee = feeCents + (storedRevenue._sum.platformFeeCents || 0);
    const totalNet = netCents + (storedRevenue._sum.creatorNetCents || 0);

    // Get stream stats
    const [viewerSessions, eventCounts] = await Promise.all([
      prisma.viewerSession.count({ where: { streamId } }),
      prisma.feedEvent.groupBy({
        by: ['event'],
        where: { streamId },
        _count: true,
      }),
    ]);

    const eventMap = new Map(eventCounts.map((e) => [e.event, e._count]));

    res.json({
      earnings: {
        streamId,
        title: stream.title,
        startedAt: stream.startedAt,
        endedAt: stream.endedAt,
        grossCents: totalGross,
        feeCents: totalFee,
        netCents: totalNet,
        giftCents,
        giftCount: gifts.length,
        grossUsd: (totalGross / 100).toFixed(2),
        netUsd: (totalNet / 100).toFixed(2),
      },
      stats: {
        totalViewers: viewerSessions,
        peakViewers: stream.peakViewers,
        likes: eventMap.get('like') || 0,
        comments: eventMap.get('comment') || 0,
        follows: eventMap.get('follow_creator') || 0,
        shares: eventMap.get('share_stream') || 0,
        earningsPerViewer: viewerSessions > 0 ? ((totalNet / 100) / viewerSessions).toFixed(2) : '0.00',
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/engagement/earnings-summary — Creator's overall earnings dashboard
engagementRouter.get('/earnings-summary', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
    });
    if (!creator) return res.status(403).json({ error: 'Creator profile required' });

    // All streams for this creator
    const streams = await prisma.stream.findMany({
      where: { creatorId: creator.id },
      select: {
        id: true, title: true, startedAt: true, endedAt: true,
        peakViewers: true, status: true,
        _count: { select: { gifts: true, chatMessages: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    // Total gift revenue — keyed on creatorId so off-live gifts count.
    const totalGifts = await prisma.gift.aggregate({
      where: { creatorId: creator.id },
      _sum: { threads: true },
      _count: true,
    });

    // Gifts hold LIVE_HOLD_DAYS / OFFLIVE_HOLD_DAYS before they're withdrawable.
    const nowForHold = new Date();
    const [heldAgg, nextHold] = await Promise.all([
      prisma.gift.aggregate({
        where: { creatorId: creator.id, holdUntil: { gt: nowForHold } },
        _sum: { threads: true },
      }),
      prisma.gift.findFirst({
        where: { creatorId: creator.id, holdUntil: { gt: nowForHold } },
        orderBy: { holdUntil: 'asc' },
        select: { holdUntil: true },
      }),
    ]);
    const heldThreads = heldAgg._sum.threads || 0;

    const totalThreads = totalGifts._sum.threads || 0;
    const totalGrossCents = threadsToCents(totalThreads);
    const totalNetCents = totalGrossCents;

    // Per-stream earnings
    const streamGifts = await prisma.gift.groupBy({
      by: ['streamId'],
      where: { stream: { creatorId: creator.id } },
      _sum: { threads: true },
      _count: true,
    });
    const giftMap = new Map(streamGifts.map((g) => [g.streamId, {
      threads: g._sum.threads || 0,
      count: g._count,
    }]));

    const streamEarnings = streams.map((s) => {
      const gifts = giftMap.get(s.id) || { threads: 0, count: 0 };
      const gross = threadsToCents(gifts.threads);
      const net = gross;
      return {
        streamId: s.id,
        title: s.title,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        status: s.status,
        peakViewers: s.peakViewers,
        chatMessages: s._count.chatMessages,
        giftCount: gifts.count,
        grossCents: gross,
        netCents: net,
        grossUsd: (gross / 100).toFixed(2),
        netUsd: (net / 100).toFixed(2),
      };
    });

    // Best stream
    const bestStream = streamEarnings.reduce((best, s) =>
      s.netCents > (best?.netCents || 0) ? s : best, streamEarnings[0] || null
    );

    res.json({
      summary: {
        totalStreams: streams.length,
        totalGiftCount: totalGifts._count || 0,
        totalGrossUsd: (totalGrossCents / 100).toFixed(2),
        totalNetUsd: (totalNetCents / 100).toFixed(2),
        threadBalance: creator.threadBalance,
        // Additive: what is still clearing, and when the next tranche frees up.
        heldThreads,
        nextClearAt: nextHold?.holdUntil ? nextHold.holdUntil.toISOString() : null,
        withdrawable: Math.max(0, creator.threadBalance - heldThreads),
        platformFeeRate: '0% on gifts — 210 threads = $1, all yours',
      },
      bestStream,
      streams: streamEarnings,
    });
  } catch (err) {
    next(err);
  }
});
