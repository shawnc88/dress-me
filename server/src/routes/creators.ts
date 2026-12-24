import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { getBlockedCreatorIds, getBlockedUserIds, LISTED_PERSON } from '../utils/moderation';
import { AppError } from '../middleware/error';
import { hideClosed } from '../middleware/hideClosed';
import { scheduleWelcome } from '../services/welcome';
import { env } from '../config/env';
import { notifyAnnouncement } from '../services/smartPush';
import { sendModerationAlert } from '../services/email';
import { alertOwners } from '../services/ownerAlerts';
import { avatarLink } from '../services/liveAlerts';
import { ageStatuses, under18UserIds } from '../services/ageCheck';
import { OFFLIVE_HOLD_DAYS, getDoubleImpactWindow } from '../services/plus';
import { CREATOR_PAYOUT_RATE, threadsToCents } from '../utils/revenue';
import { giftCountsByStream, giftCountsByType } from '../services/giftCounts';
import { FREE_REPLAY_DAYS, RECENT_MIN_SECONDS } from './replays';
import rateLimit from 'express-rate-limit';

export const creatorRouter = Router();
hideClosed(creatorRouter, { username: 'username' });

const onboardSchema = z.object({
  bio: z.string().max(500).optional(),
  category: z.string().min(1).max(50).optional(),
  tierBasicPrice: z.number().int().min(0).max(99900).optional(),
  tierPremiumPrice: z.number().int().min(0).max(99900).optional(),
  tierElitePrice: z.number().int().min(0).max(99900).optional(),
});

// Become a creator
creatorRouter.post('/apply', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
    });
    if (existing) throw new AppError(400, 'Already a creator');

    const [profile] = await prisma.$transaction([
      prisma.creatorProfile.create({
        data: { userId: req.user!.userId },
      }),
      prisma.user.update({
        where: { id: req.user!.userId },
        data: { role: 'CREATOR' },
      }),
    ]);

    // Issue new token with CREATOR role
    const token = jwt.sign({ userId: req.user!.userId, role: 'CREATOR' }, env.JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as any,
    });

    scheduleWelcome(req.user!.userId);

    res.status(201).json({ profile, token });
  } catch (err) {
    next(err);
  }
});

// Complete creator onboarding
creatorRouter.post('/onboard', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { bio, category, tierBasicPrice, tierPremiumPrice, tierElitePrice } = onboardSchema.parse(req.body);
    const userId = req.user!.userId;

    // One transaction: create/find profile, promote role, apply onboarding data,
    // optionally update bio. Any failure rolls back the whole operation.
    const updated = await prisma.$transaction(async (tx) => {
      let creator = await tx.creatorProfile.findUnique({ where: { userId } });
      if (!creator) {
        creator = await tx.creatorProfile.create({ data: { userId } });
        await tx.user.update({ where: { id: userId }, data: { role: 'CREATOR' } });
      }

      const profile = await tx.creatorProfile.update({
        where: { id: creator.id },
        data: {
          category: category || 'creator',
          tierBasicPrice: tierBasicPrice ?? 0,
          tierPremiumPrice: tierPremiumPrice ?? 999,
          tierElitePrice: tierElitePrice ?? 0,
          isOnboarded: true,
        },
        include: { user: { select: { id: true, email: true, username: true, displayName: true, avatarUrl: true, role: true } } },
      });

      if (bio !== undefined) {
        await tx.user.update({ where: { id: userId }, data: { bio } });
      }

      return profile;
    });

    const token = jwt.sign({ userId, role: 'CREATOR' }, env.JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as any,
    });

    // Tell the team a creator finished setup, so someone can welcome them and
    // be in the room for their first live.
    void sendModerationAlert(`NEW CREATOR · @${updated.user.username}`, [
      `${updated.user.displayName || updated.user.username} finished creator setup (${updated.category}).`,
      `Profile: ${env.CLIENT_URL || 'https://bewithme.live'}/profile/${updated.user.username}`,
    ]);
    void alertOwners({
      type: 'owner_creator',
      title: `New creator: ${updated.user.displayName || updated.user.username}`,
      body: `@${updated.user.username} finished creator setup and can go live now.`,
      path: `/profile/${updated.user.username}`,
      action: 'See their profile',
      aboutUserId: userId,
    });

    scheduleWelcome(userId);

    res.json({ creator: updated, token });
  } catch (err) {
    next(err);
  }
});

// POST /api/creators/announce — the megaphone. One push+bell to every
// follower and fan-club member. Hard-capped at 1/day: an announcement is a
// signal; two is spam; three kills the channel for everyone.
creatorRouter.post('/announce', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 200);
    if (text.length < 3) throw new AppError(400, 'Say something first (3+ characters)');

    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true, user: { select: { displayName: true, username: true } } },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const already = await prisma.notification.findFirst({
      where: {
        type: 'announcement',
        createdAt: { gte: dayAgo },
        data: { path: ['creatorId'], equals: creator.id },
      },
      select: { id: true },
    });
    if (already) throw new AppError(429, 'One announcement per day — make it count. Try again tomorrow.');

    const result = await notifyAnnouncement(
      creator.id,
      creator.user?.displayName || 'A creator',
      text,
      creator.user?.username
    );
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

// GET /api/creators/suggested?categories=music,fitness — onboarding follow-3
// suggestions. Interest-matched first, then top creators as fill.
creatorRouter.get('/suggested', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cats = String(req.query.categories || '').split(',').map(c => c.trim()).filter(Boolean);
    const select = {
      id: true,
      category: true,
      user: { select: { username: true, displayName: true, avatarUrl: true } },
    };
    // Hidden accounts never appear, and a suggestion tile needs a portrait.
    const blocked = [...(await getBlockedCreatorIds(req.user?.userId))];
    const visible = { userId: { notIn: await under18UserIds() }, user: { hiddenFromPublic: false, avatarUrl: { not: null }, username: { not: { startsWith: 'deleted_' } } } };
    const matched = cats.length
      ? await prisma.creatorProfile.findMany({
          where: { category: { in: cats }, id: { notIn: blocked }, ...visible },
          orderBy: { totalEarnings: 'desc' },
          take: 9,
          select,
        })
      : [];
    const fill = await prisma.creatorProfile.findMany({
      where: { id: { notIn: [...blocked, ...matched.map(m => m.id)] }, ...visible },
      orderBy: { totalEarnings: 'desc' },
      take: Math.max(0, 9 - matched.length),
      select,
    });
    res.json({ creators: [...matched, ...fill].filter(c => c.user) });
  } catch (err) {
    next(err);
  }
});

const RECENT_MAX = 40;

// GET /api/creators/recent — whoever posted a clip, a photo or a recording
// lately, latest first: the "Follow a few people" list on Home. The list is made
// here because the app can't tell who may be suggested, and must not be told.
creatorRouter.get('/recent', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const me = req.user?.userId;
    const [blocked, under18] = await Promise.all([getBlockedUserIds(me), under18UserIds()]);
    const no = [...blocked, ...under18, ...(me ? [me] : [])];
    const listed = { hiddenFromPublic: false, deletedAt: null, username: { not: { startsWith: 'deleted_' } } };
    // A clip has no link to its creator's account to filter through, so those are left out by id.
    const out = await prisma.creatorProfile.findMany({ where: { OR: [{ userId: { in: no } }, { user: { NOT: listed } }] }, select: { id: true } });
    const creatorId = { notIn: out.map((c) => c.id) };
    // Clips and photos per person, so somebody who posts a lot takes one place.
    const [clips, photos, shows] = await Promise.all([
      prisma.reel.groupBy({ by: ['creatorId'], where: { creatorId }, _max: { createdAt: true }, orderBy: { _max: { createdAt: 'desc' } }, take: RECENT_MAX }),
      prisma.post.groupBy({ by: ['userId'], where: { userId: { notIn: no }, user: { ...listed, role: 'CREATOR' } }, _max: { createdAt: true }, orderBy: { _max: { createdAt: 'desc' } }, take: RECENT_MAX }),
      prisma.stream.findMany({
        where: {
          creatorId, streamType: 'PUBLIC', status: { in: ['ENDED', 'ARCHIVED'] }, replayUrl: { not: null }, startedAt: { not: null },
          endedAt: { gte: new Date(Date.now() - FREE_REPLAY_DAYS * 24 * 60 * 60 * 1000) },
        },
        orderBy: { endedAt: 'desc' }, take: 200, select: { creatorId: true, startedAt: true, endedAt: true },
      }),
    ]);
    const photographers = new Map((await prisma.creatorProfile.findMany({
      where: { userId: { in: photos.map((p) => p.userId) } }, select: { id: true, userId: true },
    })).map((c) => [c.userId, c.id]));
    const latest = new Map<string, number>();
    const add = (id: string | undefined, at: Date | null) => { if (id && at) latest.set(id, Math.max(latest.get(id) ?? 0, at.getTime())); };
    for (const c of clips) add(c.creatorId, c._max.createdAt);
    for (const p of photos) add(photographers.get(p.userId), p._max.createdAt);
    // Under a minute is no recording to show: the same rule as "Was live".
    for (const s of shows) if (s.endedAt!.getTime() - s.startedAt!.getTime() >= RECENT_MIN_SECONDS * 1000) add(s.creatorId, s.endedAt);
    const ids = [...latest].sort((a, b) => b[1] - a[1]).slice(0, RECENT_MAX).map(([id]) => id);
    res.set('Cache-Control', 'private, no-store').json({ people: await peopleCards(ids) });
  } catch (err) {
    next(err);
  }
});

/** What a row of people to follow needs, in the order given. */
async function peopleCards(ids: string[]) {
  const found = new Map((await prisma.creatorProfile.findMany({
    where: { id: { in: ids } },
    select: { id: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
  })).map((c) => [c.id, c]));
  return ids.flatMap((id) => found.get(id) ?? []).map((c) => ({
    creatorId: c.id,
    username: c.user.username,
    displayName: c.user.displayName,
    avatarUrl: avatarLink(c.user.avatarUrl),
  }));
}

const NEW_HERE_DAYS = 30;
const NEW_HERE_MAX = 12;

// GET /api/creators/new — people who joined in the last month and can be
// followed, for the "New here" row. Everyone with a picture before anyone
// without, newest first. Never the reader, anyone they follow, or across a block.
// Only people whose birth date says 18 or over; the answer does not say so.
creatorRouter.get('/new', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const me = req.user?.userId;
    const [blocked, follows] = await Promise.all([
      getBlockedUserIds(me),
      me ? prisma.userFollow.findMany({ where: { followerId: me }, select: { creatorId: true } }) : [],
    ]);
    const newest = (picture: Prisma.UserWhereInput) => prisma.creatorProfile.findMany({
      where: {
        id: { notIn: follows.map((f) => f.creatorId) },
        userId: { notIn: [...blocked, ...(me ? [me] : [])] },
        user: {
          AND: [LISTED_PERSON, picture],
          deletedAt: null,
          role: { not: 'ADMIN' },
          createdAt: { gt: new Date(Date.now() - NEW_HERE_DAYS * 24 * 60 * 60 * 1000) },
        },
      },
      orderBy: { user: { createdAt: 'desc' } },
      select: { id: true, userId: true }, // ids only: a photo can be stored as raw data
    });
    const [pictured, everyone] = await Promise.all([newest({ avatarUrl: { not: null, notIn: [''] } }), newest({})]);
    const inOrder = [...new Map([...pictured, ...everyone].map((c) => [c.id, c])).values()];
    const ages = await ageStatuses(inOrder.map((c) => c.userId));
    const ids = inOrder.filter((c) => ages.get(c.userId) === 'adult').slice(0, NEW_HERE_MAX).map((c) => c.id);
    res.set('Cache-Control', 'private, no-store').json({ people: await peopleCards(ids) });
  } catch (err) {
    next(err);
  }
});

creatorRouter.get('/me', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    const streamAgg = await prisma.stream.aggregate({
      where: { creatorId: creator.id },
      _count: true,
      _sum: { peakViewers: true },
    });

    const giftAgg = await prisma.gift.aggregate({
      // creatorId, not stream.creatorId — off-live gifts count too
      where: { creatorId: creator.id },
      _sum: { threads: true },
    });

    res.json({
      creator,
      stats: {
        totalStreams: streamAgg._count,
        totalViewers: streamAgg._sum.peakViewers || 0,
        avgViewers: streamAgg._count > 0 ? Math.round((streamAgg._sum.peakViewers || 0) / streamAgg._count) : 0,
        totalGiftsReceived: giftAgg._sum.threads || 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/creators/me/gift-table: every gift the caller was sent, which of them
// are still on hold, and the money they add up to. The creator comes from the
// token only. Read in one snapshot, with one `now`, so the parts belong together.
creatorRouter.get('/me/gift-table', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = await prisma.$transaction(async (tx) => {
      const creator = await tx.creatorProfile.findUnique({
        where: { userId: req.user!.userId },
        select: { id: true, threadBalance: true },
      });
      if (!creator) throw new AppError(403, 'Creator profile required');
      const mine = { creatorId: creator.id };
      const onHold = { ...mine, holdUntil: { gt: new Date() } };
      const received = await giftCountsByType(mine, tx);
      const held = await giftCountsByType(onHold, tx);
      const next = await tx.gift.findFirst({ where: onHold, orderBy: { holdUntil: 'asc' }, select: { holdUntil: true } });
      const payouts = await tx.payoutRequest.groupBy({ by: ['status'], where: mine, _sum: { threads: true, amountCents: true } });
      const of = (status: string) => payouts.find((p) => p.status === status)?._sum;
      const sum = (list: { threads: number }[]) => list.reduce((n, g) => n + g.threads, 0);
      return {
        received,
        held,
        money: {
          balance: creator.threadBalance,
          heldThreads: sum(held),
          nextClearAt: next?.holdUntil?.toISOString() ?? null,
          holdDays: Math.max(env.LIVE_HOLD_DAYS, OFFLIVE_HOLD_DAYS),
          payoutRate: CREATOR_PAYOUT_RATE,
          receivedThreads: sum(received),
          pendingThreads: of('PENDING')?.threads ?? 0,
          paidThreads: of('PAID')?.threads ?? 0,
          paidOutCents: of('PAID')?.amountCents ?? 0,
        },
      };
    }, { isolationLevel: 'RepeatableRead' });
    res.set('Cache-Control', 'private, no-store').json(body);
  } catch (err) {
    next(err);
  }
});

// Get creator dashboard stats
creatorRouter.get('/dashboard', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      include: {
        streams: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            title: true,
            status: true,
            viewerCount: true,
            peakViewers: true,
            startedAt: true,
            endedAt: true,
          },
        },
        _count: { select: { streams: true, giveaways: true } },
      },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    // Calculate earnings in USD (210 threads = $1)
    const earningsUsd = (creator.threadBalance / 210).toFixed(2);

    res.json({
      profile: creator,
      stats: {
        totalStreams: creator._count.streams,
        totalGiveaways: creator._count.giveaways,
        threadBalance: creator.threadBalance,
        earningsUsd,
        recentStreams: creator.streams,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Get detailed analytics for creator
creatorRouter.get('/analytics', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    const { days = '30' } = req.query;
    const sinceDate = new Date();
    sinceDate.setDate(sinceDate.getDate() - Number(days));

    // All streams with full data
    const allStreams = await prisma.stream.findMany({
      where: { creatorId: creator.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        title: true,
        status: true,
        streamType: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        endedAt: true,
        createdAt: true,
        _count: { select: { chatMessages: true, gifts: true } },
      },
    });

    // Streams in the requested period
    const periodStreams = allStreams.filter((s) => s.createdAt >= sinceDate);

    // Gift earnings breakdown (per stream, in period)
    const giftMap = await giftCountsByStream({ stream: { creatorId: creator.id }, createdAt: { gte: sinceDate } });

    // Gift earnings by type (includes off-live gifts)
    const giftsByType = await giftCountsByType({ creatorId: creator.id, createdAt: { gte: sinceDate } });

    // Daily viewer data (for trend chart)
    const dailyStreams = await prisma.stream.findMany({
      where: {
        creatorId: creator.id,
        startedAt: { gte: sinceDate },
      },
      select: { startedAt: true, peakViewers: true, viewerCount: true },
      orderBy: { startedAt: 'asc' },
    });

    // Aggregate daily viewers
    const dailyViewers: Record<string, { viewers: number; streams: number }> = {};
    for (const s of dailyStreams) {
      if (!s.startedAt) continue;
      const day = s.startedAt.toISOString().slice(0, 10);
      if (!dailyViewers[day]) dailyViewers[day] = { viewers: 0, streams: 0 };
      dailyViewers[day].viewers += s.peakViewers;
      dailyViewers[day].streams += 1;
    }
    const viewerTrend = Object.entries(dailyViewers)
      .map(([date, data]) => ({ date, ...data }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Totals
    const totalViewers = allStreams.reduce((sum, s) => sum + s.peakViewers, 0);
    const totalChatMessages = allStreams.reduce((sum, s) => sum + s._count.chatMessages, 0);
    const everyShow = await giftCountsByStream({ stream: { creatorId: creator.id } });
    const totalGifts = [...everyShow.values()].reduce((sum, g) => sum + g.count, 0);

    // Average stream duration (minutes) for ended streams
    const endedStreams = allStreams.filter((s) => s.startedAt && s.endedAt);
    const avgDurationMin = endedStreams.length > 0
      ? Math.round(
          endedStreams.reduce((sum, s) => sum + (new Date(s.endedAt!).getTime() - new Date(s.startedAt!).getTime()), 0) /
          endedStreams.length / 60000
        )
      : 0;

    // Top 5 streams by peak viewers
    const topStreams = [...allStreams]
      .sort((a, b) => b.peakViewers - a.peakViewers)
      .slice(0, 5)
      .map((s) => ({
        ...s,
        gifts: giftMap.get(s.id) || { threads: 0, count: 0 },
        durationMin: s.startedAt && s.endedAt
          ? Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60000)
          : null,
      }));

    // Recent streams with enriched data
    const recentStreams = periodStreams.slice(0, 20).map((s) => ({
      ...s,
      gifts: giftMap.get(s.id) || { threads: 0, count: 0 },
      durationMin: s.startedAt && s.endedAt
        ? Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60000)
        : null,
    }));

    res.json({
      summary: {
        totalStreams: allStreams.length,
        periodStreams: periodStreams.length,
        totalViewers,
        avgViewers: allStreams.length > 0 ? Math.round(totalViewers / allStreams.length) : 0,
        totalChatMessages,
        totalGifts,
        threadBalance: creator.threadBalance,
        earningsUsd: (creator.threadBalance / 210).toFixed(2),
        avgDurationMin,
      },
      viewerTrend,
      giftsByType,
      topStreams,
      recentStreams,
    });
  } catch (err) {
    next(err);
  }
});

// Get stream key
creatorRouter.get('/stream-key', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { streamKey: true },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');
    res.json({ streamKey: creator.streamKey });
  } catch (err) {
    next(err);
  }
});

// ─── PUT /api/creators/me/double-impact ───────────────────────────────────
// The creator declares ONE hour a week where a Plus member's gifts count
// double. Score only — Threads are never minted (BWM-PLUS-GIFTING §2 P4).
creatorRouter.put('/me/double-impact', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { day, hour, tz } = z.object({
      day: z.number().int().min(0).max(6).nullable(),
      hour: z.number().int().min(0).max(23).nullable(),
      tz: z.string().min(1).max(64).optional(),
    }).parse(req.body ?? {});

    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    // Both or neither — a day without an hour isn't a window.
    const clear = day === null || hour === null;

    // Reject a tz Intl can't resolve, or the window would silently fall back.
    if (!clear && tz) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
      } catch {
        throw new AppError(400, `Unknown time zone: ${tz}`);
      }
    }

    const updated = await prisma.creatorProfile.update({
      where: { id: creator.id },
      data: clear
        ? { doubleImpactDay: null, doubleImpactHour: null, doubleImpactTz: null }
        : { doubleImpactDay: day, doubleImpactHour: hour, ...(tz ? { doubleImpactTz: tz } : {}) },
      select: { doubleImpactDay: true, doubleImpactHour: true, doubleImpactTz: true },
    });

    res.json({ ...updated, window: getDoubleImpactWindow(updated) });
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/creators/:username/gift-wall ────────────────────────────────
// Public proof that gifting happens here. Hidden accounts are excluded, and
// a top gifter needs a real portrait to show up (letter avatars read as bots).
creatorRouter.get('/:username/gift-wall', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const username = String(req.params.username || '').trim();
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true, hiddenFromPublic: true, creatorProfile: { select: { id: true, isLive: true } } },
    });
    if (!user || user.hiddenFromPublic || !user.creatorProfile) {
      throw new AppError(404, 'Creator not found');
    }
    const blocked = await getBlockedUserIds(req.user?.userId);
    if (blocked.has(user.id) && req.user?.role !== 'ADMIN') throw new AppError(404, 'Creator not found');
    const creatorId = user.creatorProfile.id;
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [weekGifts, topTypes, liveStream, nextStream] = await Promise.all([
      prisma.gift.findMany({
        where: { creatorId, createdAt: { gte: weekAgo } },
        select: { senderId: true, threads: true, scoreMultiplier: true },
      }),
      giftCountsByType({ creatorId, createdAt: { gte: weekAgo } }),
      prisma.stream.findFirst({
        where: { creatorId, status: 'LIVE' },
        select: { id: true, title: true },
      }),
      prisma.stream.findFirst({
        where: { creatorId, status: 'SCHEDULED', scheduledFor: { gte: new Date() } },
        orderBy: { scheduledFor: 'asc' },
        select: { id: true, title: true, scheduledFor: true },
      }),
    ]);

    const weekThreads = weekGifts.reduce((sum, g) => sum + g.threads, 0);

    // All-time top gifters, scored (threads x multiplier) so Double Impact
    // shows up where fans compete. Payout math still sums raw threads.
    const gifters = await prisma.gift.findMany({
      where: { creatorId },
      select: { senderId: true, threads: true, scoreMultiplier: true },
    });
    const totals = new Map<string, { threads: number; score: number }>();
    for (const g of gifters) {
      const row = totals.get(g.senderId) || { threads: 0, score: 0 };
      row.threads += g.threads;
      row.score += g.threads * (g.scoreMultiplier || 1);
      totals.set(g.senderId, row);
    }
    const ranked = [...totals.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 24);
    const gifterUsers = ranked.length
      ? await prisma.user.findMany({
          where: {
            id: { in: ranked.map(([id]) => id), notIn: [...blocked] },
            hiddenFromPublic: false,
            avatarUrl: { not: null },
            username: { not: { startsWith: 'deleted_' } },
          },
          select: { id: true, username: true, displayName: true, avatarUrl: true },
        })
      : [];
    const gifterMap = new Map(gifterUsers.map((u) => [u.id, u]));

    res.json({
      week: {
        threads: weekThreads,
        cents: threadsToCents(weekThreads),
        fans: new Set(weekGifts.map((g) => g.senderId)).size,
      },
      topGifts: [...topTypes].sort((a, b) => b.count - a.count).slice(0, 5).map((t) => ({ giftType: t.type, count: t.count })),
      topGifters: ranked
        .map(([id, row]) => {
          const u = gifterMap.get(id);
          if (!u) return null;
          return {
            userId: u.id,
            username: u.username,
            displayName: u.displayName,
            avatarUrl: u.avatarUrl,
            threads: row.threads,
            score: row.score,
          };
        })
        .filter(Boolean)
        .slice(0, 10),
      live: !!liveStream,
      liveStreamId: liveStream?.id ?? null,
      nextShow: nextStream
        ? { id: nextStream.id, title: nextStream.title, scheduledFor: nextStream.scheduledFor }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/creators/founding-apply ────────────────────────────────────
// The founding-creator pitch form (pages/founding.tsx). PUBLIC on purpose —
// almost nobody applying has an account yet — so it is rate-limited per IP
// and every field is length-capped. It persists the row AND emails the owner,
// because a founding application that sits unseen for a week is a lost
// creator (white-glove onboarding is the whole offer).
const foundingApplyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many applications from this network. Try again later.', statusCode: 429 } },
});

const foundingApplySchema = z.object({
  name: z.string().trim().min(1).max(200),
  handle: z.string().trim().min(1).max(200),
  platform: z.string().trim().min(1).max(200),
  cityTz: z.string().trim().min(1).max(200),
  streams: z.string().trim().min(1).max(200),
  contact: z.string().trim().min(1).max(200),
  // First-touch utm/referrer blob from the page. Capped on serialize so a
  // public endpoint can't be used to store arbitrary payloads.
  attribution: z.record(z.any()).optional(),
});

creatorRouter.post('/founding-apply', foundingApplyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = foundingApplySchema.parse(req.body ?? {});
    const attribution =
      data.attribution && JSON.stringify(data.attribution).length <= 2000 ? data.attribution : undefined;

    const row = await prisma.foundingApplication.create({
      data: {
        name: data.name,
        handle: data.handle,
        platform: data.platform,
        cityTz: data.cityTz,
        streams: data.streams,
        contact: data.contact,
        attribution: attribution as any,
      },
      select: { id: true },
    });

    sendModerationAlert(`FOUNDING APPLICATION \u00b7 ${data.handle}`, [
      `Name: ${data.name}`,
      `Handle: ${data.handle}`,
      `Platform: ${data.platform}`,
      `City / timezone: ${data.cityTz}`,
      `Streams: ${data.streams}`,
      `Contact: ${data.contact}`,
      attribution ? `Attribution: ${JSON.stringify(attribution)}` : 'Attribution: —',
      `Application: ${row.id}`,
    ]).catch(() => {});

    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});
