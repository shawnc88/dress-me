import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { heartsOnStreams } from '../services/hearts';
import { isPlus } from '../services/plus';
import { assertNotBlocked, canWatchStream, recordingHidden, shownRecordings } from '../services/streamAccess';
import { getBlockedCreatorIds, getBlockedUserIds } from '../utils/moderation';
import { recordingStill } from '../utils/recordingStill';
import { threadsToCents } from '../utils/revenue';

export const replayRouter = Router();
/** Mounted at /api/streams, after streamRouter — same trick as suiteRouter. */
export const streamReplayRouter = Router();
hideClosed(streamReplayRouter, { id: 'stream' });

// ─── Plus perk P6: the replay library ────────────────────────────────────
// Last 14 days only. That window is the product: it is a reason to keep
// paying, and it keeps us from becoming a VOD archive we never promised.

const REPLAY_WINDOW_DAYS = 14;
// A show's recording is open to everyone for this long after it ends; past
// that it is the Plus library.
export const FREE_REPLAY_DAYS = 14;
/** A show that ended. Mux's "recording ready" message can move it on to ARCHIVED. */
const OVER = ['ENDED', 'ARCHIVED'] as const;
const MAX_PER_CREATOR = 20;
const PREVIEW_COUNT = 6;

interface ReplayRow {
  streamId: string;
  title: string;
  endedAt: string | null;
  thumbnailUrl: string | null;
  creator: {
    creatorId: string;
    username: string | null;
    displayName: string | null;
    avatarUrl: string | null;
  };
}

/** CreatorProfile ids this viewer's shelf is built from. */
async function shelfCreatorIds(userId: string, following: boolean): Promise<string[]> {
  if (following) {
    const follows = await prisma.userFollow.findMany({
      where: { followerId: userId },
      select: { creatorId: true },
      take: 500,
    });
    return follows.map((f) => f.creatorId);
  }
  const featured = await prisma.featuredSlot.findMany({
    orderBy: { position: 'asc' },
    select: { creatorId: true },
    take: 50,
  });
  return featured.map((f) => f.creatorId);
}

/** For shows that never set a cover. */
const STILL_SIZE = 'width=480&height=854&fit_mode=crop';

async function loadReplays(
  viewer: NonNullable<Request['user']>,
  following: boolean,
  limit: number,
  // Staff see every recording from everyone, with no cut-off date.
  everything = false,
): Promise<ReplayRow[]> {
  const { userId } = viewer;
  let allowed: string[] = [];
  if (!everything) {
    const creatorIds = await shelfCreatorIds(userId, following);
    if (creatorIds.length === 0) return [];

    const blocked = await getBlockedCreatorIds(userId);
    allowed = creatorIds.filter((id) => !blocked.has(id));
    if (allowed.length === 0) return [];
  }

  const since = new Date(Date.now() - REPLAY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const streams = shownRecordings(viewer, 200, (page) => prisma.stream.findMany({
    where: {
      ...(everything ? {} : { creatorId: { in: allowed }, endedAt: { gte: since }, streamType: 'PUBLIC' as const }),
      status: { in: [...OVER] },
      replayUrl: { not: null },
      // Hidden and deleted accounts stay out of every shelf.
      creator: { user: { hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } } },
    },
    orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
    ...page,
    select: {
      id: true,
      title: true,
      endedAt: true,
      replayUrl: true,
      thumbnailUrl: true,
      creatorId: true,
      creator: {
        select: { id: true, userId: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
      },
    },
  }));

  // Cap each creator's shelf so one prolific streamer can't own the page.
  const perCreator = new Map<string, number>();
  const rows: ReplayRow[] = [];
  for await (const s of streams) {
    const used = perCreator.get(s.creatorId) || 0;
    if (!everything && used >= MAX_PER_CREATOR) continue;
    perCreator.set(s.creatorId, used + 1);
    rows.push({
      streamId: s.id,
      title: s.title,
      endedAt: s.endedAt ? s.endedAt.toISOString() : null,
      thumbnailUrl: s.thumbnailUrl || recordingStill(s.replayUrl, STILL_SIZE),
      creator: {
        creatorId: s.creator?.id ?? s.creatorId,
        username: s.creator?.user?.username ?? null,
        displayName: s.creator?.user?.displayName ?? null,
        avatarUrl: s.creator?.user?.avatarUrl ?? null,
      },
    });
    if (rows.length >= limit) break;
  }
  return rows;
}

export const RECENT_MIN_SECONDS = 60;
const RECENT_MAX_PER_CREATOR = 2;

// GET /api/replays/recent?limit= — "Was live": open shows anyone may watch
// again. Works signed out; a signed-in viewer never sees a blocked creator.
replayRouter.get('/recent', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(20, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
    const blocked = await getBlockedCreatorIds(req.user?.userId);
    const rows = shownRecordings(req.user, 200, (page) => prisma.stream.findMany({
      where: {
        streamType: 'PUBLIC',
        status: { in: [...OVER] },
        replayUrl: { not: null },
        startedAt: { not: null },
        endedAt: { gte: new Date(Date.now() - FREE_REPLAY_DAYS * 24 * 60 * 60 * 1000) },
        ...(blocked.size > 0 ? { creatorId: { notIn: [...blocked] } } : {}),
        creator: {
          user: {
            hiddenFromPublic: false,
            // The house accounts have their own shelf; this one is real people.
            NOT: [{ username: { startsWith: 'deleted_' } }, { username: { startsWith: 'bwm.' } }],
          },
        },
      },
      orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
      ...page,
      select: {
        id: true, title: true, startedAt: true, endedAt: true, replayUrl: true, thumbnailUrl: true, creatorId: true,
        creator: { select: { userId: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } },
      },
    }));

    const perCreator = new Map<string, number>();
    const replays = [];
    for await (const s of rows) {
      const seconds = Math.floor((s.endedAt!.getTime() - s.startedAt!.getTime()) / 1000);
      if (seconds < RECENT_MIN_SECONDS) continue;
      const used = perCreator.get(s.creatorId) || 0;
      if (used >= RECENT_MAX_PER_CREATOR) continue;
      perCreator.set(s.creatorId, used + 1);
      replays.push({
        id: s.id,
        title: s.title,
        endedAt: s.endedAt!.toISOString(),
        seconds,
        playbackId: /stream\.mux\.com\/([^./?]+)/.exec(s.replayUrl || '')?.[1] ?? null,
        thumbnailUrl: s.thumbnailUrl || recordingStill(s.replayUrl, STILL_SIZE),
        creator: { creatorId: s.creatorId, userId: s.creator.userId, ...s.creator.user },
      });
      if (replays.length >= limit) break;
    }
    const hearts = await heartsOnStreams(replays.map((r) => r.id), req.user?.userId);
    res.set('Cache-Control', 'private, no-store').json({ replays: replays.map((r) => ({ ...r, ...hearts(r.id) })) });
  } catch (err) {
    next(err);
  }
});

// GET /api/replays?following=1&limit=
replayRouter.get('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const following = String(req.query.following ?? '1') !== '0';
    const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 24));

    // The last 14 days are free for everyone now, so the shelf is too.
    const staff = req.user!.role === 'ADMIN';
    const items = await loadReplays(req.user!, following, staff ? 60 : limit, staff);

    // Which ones they've already opened (the shelf dims them).
    const watched = items.length
      ? await prisma.replayView.findMany({
          where: { userId, streamId: { in: items.map((i) => i.streamId) } },
          select: { streamId: true },
        })
      : [];
    const watchedSet = new Set(watched.map((w) => w.streamId));

    res.set('Cache-Control', 'private, no-store').json({
      replays: items.map((i) => ({ ...i, watched: watchedSet.has(i.streamId) })),
      windowDays: REPLAY_WINDOW_DAYS,
      following,
    });
  } catch (err) {
    next(err);
  }
});

type ReplayStream = {
  status: string; replayUrl: string | null; endedAt: Date | null; streamType: string; creatorId: string;
  creator: { userId: string; user: { username: string; hiddenFromPublic: boolean } };
};

/** The one rule for a recording: who may play it, and so who may like it. */
async function watchableReplay<T extends ReplayStream>(stream: T | null, user: Request['user']): Promise<T> {
  if (!stream || !stream.replayUrl || !OVER.some((s) => s === stream.status)) {
    throw new AppError(404, 'Replay not found');
  }
  // Someone who deleted their account took their recordings with them.
  if (stream.creator.user.hiddenFromPublic || stream.creator.user.username.startsWith('deleted_')) {
    throw new AppError(404, 'Replay not found');
  }
  if (user?.role !== 'ADMIN' && (await getBlockedCreatorIds(user?.userId)).has(stream.creatorId)) throw new AppError(404, 'Replay not found');
  // Before the members and Plus answers: those would say there is one.
  if (await recordingHidden(user, stream.creator.userId)) throw new AppError(404, 'Replay not found');

  // A members-only show stays members-only once it is a recording. Neither
  // the free window nor Plus opens it; the same membership that opened the
  // live room does (see GET /api/streams/:id).
  if (!(await canWatchStream(stream, user))) {
    throw new AppError(403, 'This recording is for members.').withCode('MEMBERS_ONLY');
  }

  // The creator watching their own replay is not spending a Plus perk.
  const own = !!user && stream.creator.userId === user.userId;
  const free = !!stream.endedAt && stream.endedAt.getTime() >= Date.now() - FREE_REPLAY_DAYS * 24 * 60 * 60 * 1000;
  if (!own && !free && user?.role !== 'ADMIN' && !(user && (await isPlus(user.userId)))) {
    throw new AppError(403, 'Replays are a Plus perk.').withCode('PLUS_REQUIRED');
  }
  return stream;
}

// POST /api/streams/:id/like — a heart on a show, live or recorded. A second
// one takes it back. Only for people who may watch it.
streamReplayRouter.post('/:id/like', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = req.params.id;
    const userId = req.user!.userId;
    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      select: {
        status: true, replayUrl: true, endedAt: true, streamType: true, creatorId: true,
        creator: { select: { userId: true, user: { select: { username: true, hiddenFromPublic: true } } } },
      },
    });
    if (stream?.status === 'LIVE') {
      await assertNotBlocked(req.user, stream.creator.userId);
      if (stream.creator.user.hiddenFromPublic && stream.creator.userId !== userId) throw new AppError(404, 'Stream not found');
      if (!(await canWatchStream(stream, req.user))) throw new AppError(403, 'This show is for members.').withCode('MEMBERS_ONLY');
    } else await watchableReplay(stream, req.user);

    const taken = await prisma.streamLike.deleteMany({ where: { streamId, userId } });
    // Two taps at once make one like, never an error.
    if (!taken.count) await prisma.streamLike.createMany({ data: [{ streamId, userId }], skipDuplicates: true });
    res.json({ liked: !taken.count, likes: await prisma.streamLike.count({ where: { streamId } }) });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/replay — the player payload. Free for everyone, signed
// in or not, for FREE_REPLAY_DAYS after the show; older ones are Plus only.
streamReplayRouter.get('/:id/replay', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId ?? null;
    const streamId = req.params.id;

    const stream = await watchableReplay(await prisma.stream.findUnique({
      where: { id: streamId },
      select: {
        id: true,
        title: true,
        description: true,
        category: true,
        thumbnailUrl: true,
        status: true,
        replayUrl: true,
        streamType: true,
        startedAt: true,
        endedAt: true,
        peakViewers: true,
        creatorId: true,
        creator: {
          select: {
            id: true,
            userId: true,
            category: true,
            user: {
              select: { username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true },
            },
          },
        },
      },
    }), req.user);
    const ownReplay = stream.creator.userId === userId;

    // The gift wall for THIS show — the proof that the room was generous.
    const gifts = await prisma.gift.findMany({
      where: { streamId },
      select: { senderId: true, threads: true, giftType: true, scoreMultiplier: true },
    });
    const threads = gifts.reduce((sum, g) => sum + g.threads, 0);
    const byType = new Map<string, number>();
    const byFan = new Map<string, { threads: number; score: number }>();
    for (const g of gifts) {
      byType.set(g.giftType, (byType.get(g.giftType) || 0) + 1);
      const row = byFan.get(g.senderId) || { threads: 0, score: 0 };
      row.threads += g.threads;
      row.score += g.threads * (g.scoreMultiplier || 1);
      byFan.set(g.senderId, row);
    }
    const ranked = [...byFan.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 12);
    const gifterUsers = ranked.length
      ? await prisma.user.findMany({
          where: {
            id: { in: ranked.map(([id]) => id), notIn: [...(await getBlockedUserIds(userId))] },
            hiddenFromPublic: false,
            avatarUrl: { not: null },
            username: { not: { startsWith: 'deleted_' } },
          },
          select: { id: true, username: true, displayName: true, avatarUrl: true },
        })
      : [];
    const gifterMap = new Map(gifterUsers.map((u) => [u.id, u]));

    // One row per (member, replay) — the unique key makes this the "distinct
    // replays opened" counter /api/plus/me reports.
    if (userId && !ownReplay) {
      await prisma.replayView
        .upsert({
          where: { userId_streamId: { userId, streamId } },
          create: { userId, streamId },
          update: {},
        })
        .catch((err: any) => logger.warn(`ReplayView upsert failed: ${err?.message || err}`));
    }

    res.set('Cache-Control', 'private, no-store').json({
      replayUrl: stream.replayUrl,
      stream: {
        id: stream.id,
        title: stream.title,
        description: stream.description,
        category: stream.category || stream.creator?.category || null,
        thumbnailUrl: stream.thumbnailUrl,
        startedAt: stream.startedAt,
        endedAt: stream.endedAt,
        peakViewers: stream.peakViewers,
        ...(await heartsOnStreams([stream.id], userId))(stream.id),
      },
      creator: {
        creatorId: stream.creator?.id ?? stream.creatorId,
        username: stream.creator?.user?.username ?? null,
        displayName: stream.creator?.user?.displayName ?? null,
        avatarUrl: stream.creator?.user?.avatarUrl ?? null,
      },
      giftWall: {
        threads,
        cents: threadsToCents(threads),
        fans: byFan.size,
        topGifts: [...byType.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([giftType, count]) => ({ giftType, count })),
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
          .filter(Boolean),
      },
    });
  } catch (err) {
    next(err);
  }
});
