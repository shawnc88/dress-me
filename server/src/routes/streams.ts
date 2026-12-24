import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth, requireRole } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { AppError } from '../middleware/error';
import { bookOnce } from '../middleware/bookOnce';
import { createMuxLiveStream, getMuxStreamStatus, isMuxConfigured, MUX_RTMP_URL, type LatencyMode } from '../services/streaming/mux';
import { egressIsStuck, findLayoutPage, isLivekitConfigured, peopleInRoom, startRtmpEgress, stopEgress, verifyPublisherTracks } from '../services/streaming/livekit';
import { closeSuite } from '../services/suite/guests';
import { getMoneyMoments } from '../services/moneyMoments';
import { assertMayBeOnAir } from '../services/ageCheck';
import { openShows } from '../services/birthDate';
import { beingEnded, cameraNews, endedByItself, hostSays } from '../services/cameraWatch';
import { endShow } from '../services/endShow';
import { countWatching } from '../services/presence';
import { getBlockedCreatorIds, getBlockedUserIds } from '../utils/moderation';
import { logger } from '../utils/logger';
import { heartsOnStreams } from '../services/hearts';
import { assertNotBlocked, canWatchStream, playbackFor, shownRecordings, showsShownTo, statusShownTo } from '../services/streamAccess';

export const streamRouter = Router();
hideClosed(streamRouter, { id: 'stream' });

const createStreamSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  category: z.string().max(40).optional(),
  streamType: z.enum(['PUBLIC', 'PREMIUM', 'ELITE', 'PRIVATE']).default('PUBLIC'),
  scheduledFor: z.string().datetime().optional(),
  recurrenceRule: z.enum(['weekly']).optional(),
  latencyMode: z.enum(['standard', 'reduced', 'low']).default('low'),
  reconnectWindow: z.number().min(0).max(1800).default(60),
  ingestMode: z.enum(['rtmp', 'browser']).default('rtmp'),
});

// List live/upcoming streams
/**
 * What a stream looks like to the public. The raw rows carry the RTMP stream
 * key (anyone holding it can broadcast into that creator's room) and the
 * creator's payout handle, balance and earnings, none of which belong in a
 * public response.
 */
export function publicStream<T extends Record<string, any>>(stream: T) {
  const { muxStreamKey, muxStreamId, livekitEgressId, cameraOff, cameraGoneAt, cameraCheckedAt, cameraToldAt, recorderDownAt, creator, ...rest } = stream;
  return {
    ...rest,
    camera: cameraNews({ status: rest.status, cameraGoneAt, cameraOff, recorderDownAt }),
    endedByItself: endedByItself({ status: rest.status, endedAt: rest.endedAt, cameraGoneAt, cameraCheckedAt, cameraOff, recorderDownAt }),
    creator: creator
      ? {
          id: creator.id,
          userId: creator.userId,
          category: creator.category,
          isLive: creator.isLive,
          isOnboarded: creator.isOnboarded,
          socialLinks: creator.socialLinks ?? null,
          user: creator.user,
        }
      : undefined,
  };
}

/** The creator fields a public list may carry: never keys, payout details, balance or earnings. */
export const publicCreatorSelect = {
  id: true, userId: true, category: true, isLive: true, isOnboarded: true, socialLinks: true, createdAt: true,
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} as const;

/** Members-only shows this viewer may enter: their own, and those of creators they are a member of. */
async function memberOnlyShows(userId: string | undefined) {
  if (!userId) return [];
  const [subs, grants] = await Promise.all([
    prisma.fanSubscription.findMany({ where: { userId, status: 'ACTIVE' }, select: { creatorId: true } }),
    prisma.fanSubGrant.findMany({
      where: { recipientUserId: userId, status: 'ACTIVE', currentPeriodEnd: { gt: new Date() } },
      select: { creatorId: true },
    }),
  ]);
  const ids = [...new Set([...subs, ...grants].map((s) => s.creatorId))];
  return [{ creator: { userId } }, ...(ids.length ? [{ creatorId: { in: ids } }] : [])];
}

const stillOnAir = new Map<string, number>();

/**
 * A show nobody is watching after 2 hours is usually one whose "ended" message
 * never reached us. Ask Mux first: a host may really be alone on air that long.
 */
async function endStaleStreams() {
  const now = Date.now();
  const stale = await prisma.stream.findMany({
    where: { status: 'LIVE', startedAt: { lt: new Date(now - 2 * 60 * 60 * 1000) } },
    select: { id: true, muxStreamId: true, creator: { select: { userId: true } } },
    take: 20,
  });
  for (const s of stale) {
    if ((stillOnAir.get(s.id) ?? 0) > now) continue;
    if (await countWatching(s.id, s.creator.userId)) continue;
    if (s.muxStreamId && isMuxConfigured()) {
      const onAir = await getMuxStreamStatus(s.muxStreamId).then((m) => m.status === 'active').catch(() => false);
      if (onAir) { stillOnAir.set(s.id, now + 5 * 60_000); continue; }
    }
    stillOnAir.delete(s.id);
    await prisma.stream.updateMany({ where: { id: s.id, status: 'LIVE' }, data: { status: 'ENDED', endedAt: new Date() } });
  }
}

streamRouter.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status = 'LIVE', limit = '20', offset = '0' } = req.query;

    // Hide blocked creators' streams instantly (App Store Guideline 1.2).
    const blockedCreatorIds = await getBlockedCreatorIds(req.user?.userId);

    if (status === 'LIVE') {
      await endStaleStreams();
    }

    const where: Prisma.StreamWhereInput = {
      status: status as any,
      AND: [
        // Open shows, plus the viewer's own and those of creators they are a
        // member of. Staff may enter every room, so they see every show.
        ...(req.user?.role === 'ADMIN' ? [] : [{ OR: [{ streamType: 'PUBLIC' as const }, ...(await memberOnlyShows(req.user?.userId))] }]),
        // Only from accounts that may be listed. A hidden creator still sees
        // their own: the studio and Go live find their booked show here.
        {
          OR: [
            { creator: { user: { hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } } } },
            ...(req.user ? [{ creator: { userId: req.user.userId } }] : []),
          ],
        },
      ],
      ...(blockedCreatorIds.size > 0 ? { creatorId: { notIn: [...blockedCreatorIds] } } : {}),
      // The Scheduled shelf only makes sense for streams with a real, upcoming
      // date — undated placeholders and past sessions would sit there forever.
      // 1h grace keeps a session visible while it's starting late.
      ...(status === 'SCHEDULED'
        ? { scheduledFor: { gte: new Date(Date.now() - 60 * 60 * 1000) } }
        : {}),
    };
    const orderBy: Prisma.StreamOrderByWithRelationInput[] = status === 'SCHEDULED' ? [{ scheduledFor: 'asc' }] : [{ viewerCount: 'desc' }, { id: 'desc' }];
    let page: Prisma.StreamFindManyArgs = { where, orderBy, take: Number(limit), skip: Number(offset) };

    // Shows that are over: pick the page first, from what this viewer may see.
    if (status !== 'LIVE' && status !== 'SCHEDULED' && req.user?.role !== 'ADMIN') {
      const from = Number(offset);
      const ids: string[] = [];
      let at = 0;
      for await (const s of shownRecordings(req.user, from + Math.min(Number(limit), 1000), (p) =>
        prisma.stream.findMany({ where, orderBy, ...p, select: { id: true, creator: { select: { userId: true } } } }))) {
        if (at++ >= from) ids.push(s.id);
      }
      page = { where: { id: { in: ids } }, orderBy };
    }

    const streams = await showsShownTo(req.user, await prisma.stream.findMany({
      ...page,
      include: {
        creator: {
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        },
      },
    }));

    const hearts = status === 'LIVE' ? await heartsOnStreams(streams.map((s) => s.id), req.user?.userId) : null;
    res.set('Cache-Control', 'private, no-store').json({ streams: streams.map((s) => ({ ...publicStream(s), ...hearts?.(s.id) })) });
  } catch (err) {
    next(err);
  }
});

// Get single stream (includes playback URL for viewers)
streamRouter.get('/:id', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const found = await prisma.stream.findUnique({
      where: { id: req.params.id },
      include: {
        creator: {
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        },
        polls: { where: { isActive: true } },
      },
    });
    if (!found) throw new AppError(404, 'Stream not found');

    await assertNotBlocked(req.user, found.creator.userId);
    // The page still opens, as for a show that was never recorded.
    const [stream] = await showsShownTo(req.user, [found]);
    const hasAccess = await canWatchStream(stream, req.user);

    if (!hasAccess) {
      // The show's page without anything that plays it: the live playback id,
      // the recording's address, or a still made from either.
      const { muxPlaybackId, replayUrl, thumbnailUrl, ...rest } = publicStream(stream);
      const safeStream = { ...rest, thumbnailUrl: /mux\.com/.test(thumbnailUrl ?? '') ? null : thumbnailUrl };
      return res.json({ stream: safeStream, playbackUrl: null, tokens: null });
    }

    const { playbackUrl, tokens } = playbackFor(stream.muxPlaybackId);
    res.set('Cache-Control', 'private, no-store').json({ stream: publicStream(stream), playbackUrl, tokens });
  } catch (err) {
    next(err);
  }
});

// A host whose app closed in the middle of a show: the one they can carry on with.
streamRouter.get('/mine/on-air', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findFirst({
      where: { status: 'LIVE', livekitEgressId: { not: null }, creator: { userId: req.user!.userId } },
      orderBy: { startedAt: 'desc' },
      include: { creator: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } } },
    });
    res.json({ stream: stream && !beingEnded(stream) ? publicStream(stream) : null });
  } catch (err) {
    next(err);
  }
});

// The host's screen says what their camera is doing: services/cameraWatch.ts
streamRouter.post('/:id/camera', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { state, told } = z.object({ state: z.enum(['on', 'off', 'dropped']), told: z.boolean().optional() }).parse(req.body);
    const stream = await prisma.stream.findUnique({ where: { id: req.params.id }, select: { creator: { select: { userId: true } } } });
    if (!stream) throw new AppError(404, 'Stream not found');
    if (stream.creator.userId !== req.user!.userId) throw new AppError(403, 'Not your stream');
    await hostSays(req.params.id, state, told);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/preview — asked by the live drop-down just before it
// shows. Says whether to show it at all, and gives playback only to people who
// may watch. Reading it is not a view or a join.
streamRouter.get('/:id/preview', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const me = req.user!;
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: {
        status: true,
        streamType: true,
        creatorId: true,
        muxPlaybackId: true,
        creator: { select: { userId: true } },
      },
    });
    res.setHeader('Cache-Control', 'no-store');
    if (!stream || stream.status !== 'LIVE') return res.json({ show: false, reason: 'over', url: null });

    const [blocked, myLive] = await Promise.all([
      getBlockedUserIds(me.userId),
      // On air right now. Old rooms that never got their "ended" don't count.
      prisma.stream.findFirst({
        where: {
          status: 'LIVE',
          creator: { userId: me.userId },
          startedAt: { gt: new Date(Date.now() - 12 * 60 * 60 * 1000) },
        },
        select: { id: true },
      }),
    ]);
    if (blocked.has(stream.creator.userId)) return res.json({ show: false, reason: 'blocked', url: null });
    if (myLive) return res.json({ show: false, reason: 'on-air', url: null });

    const { playbackUrl, tokens } = (await canWatchStream(stream, me))
      ? playbackFor(stream.muxPlaybackId)
      : { playbackUrl: null, tokens: null };
    const url = playbackUrl && tokens?.video ? `${playbackUrl}?token=${tokens.video}` : playbackUrl;
    res.json({ show: true, reason: null, url });
  } catch (err) {
    next(err);
  }
});

// POST /api/streams/:id/rsvp — toggle "I'm going" on a scheduled stream
streamRouter.post('/:id/rsvp', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: { id: true, creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);
    const userId = req.user!.userId;
    const existing = await prisma.streamRsvp.findUnique({
      where: { streamId_userId: { streamId: stream.id, userId } },
    });
    if (existing) {
      await prisma.streamRsvp.delete({ where: { id: existing.id } });
    } else {
      await prisma.streamRsvp.create({ data: { streamId: stream.id, userId } });
    }
    const count = await prisma.streamRsvp.count({ where: { streamId: stream.id } });
    res.json({ going: !existing, count });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/rsvps — count + whether the caller RSVP'd.
// The show's owner also gets `people`: who asked to be reminded (max 30).
streamRouter.get('/:id/rsvps', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: { creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);
    const count = await prisma.streamRsvp.count({ where: { streamId: req.params.id } });
    let mine = false;
    if (req.user) {
      mine = !!(await prisma.streamRsvp.findUnique({
        where: { streamId_userId: { streamId: req.params.id, userId: req.user.userId } },
      }));
    }
    if (req.user?.userId !== stream.creator.userId) return res.json({ count, mine });

    const blocked = await getBlockedUserIds(req.user.userId);
    const rows = await prisma.streamRsvp.findMany({
      where: { streamId: req.params.id, userId: { notIn: [...blocked] } },
      orderBy: { createdAt: 'asc' },
      select: { userId: true },
      take: 60,
    });
    const users = await prisma.user.findMany({
      where: {
        id: { in: rows.map((r) => r.userId) },
        hiddenFromPublic: false,
        username: { not: { startsWith: 'deleted_' } },
      },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const people = rows.flatMap((r) => byId.get(r.userId) ?? []).slice(0, 30);
    res.json({ count, mine, people });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/chat-preview — last few room messages for the feed's
// live-card chat ticker. A silent thumbnail reads dead; a talking room sells
// itself. Text truncated, gift lines included, deleted messages excluded.
// Who is in a room is for signed-in people: a signed-out visitor gets an empty
// list, and so does anyone who may not watch the show itself.
streamRouter.get('/:id/chat-preview', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user) return res.json({ messages: [] });
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: { streamType: true, creatorId: true, creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);
    if (!(await canWatchStream(stream, req.user))) return res.json({ messages: [] });
    const blocked = await getBlockedUserIds(req.user.userId);
    const msgs = await prisma.chatMessage.findMany({
      where: {
        streamId: req.params.id,
        isDeleted: false,
        type: { in: ['TEXT', 'GIFT'] },
        userId: { notIn: [...blocked] },
        user: { hiddenFromPublic: false },
      },
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { id: true, content: true, type: true, user: { select: { displayName: true } } },
    });
    res.json({
      messages: msgs.reverse().map(m => ({
        id: m.id,
        type: m.type,
        name: m.user?.displayName || 'Someone',
        text: (m.content || '').slice(0, 80),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/status — Check live stream status (polls Mux)
streamRouter.get('/:id/status', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: { muxStreamId: true, status: true, ingestMode: true, cameraGoneAt: true, cameraOff: true, recorderDownAt: true, creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);

    let muxStatus: string | null = null;
    if (stream.muxStreamId && isMuxConfigured()) {
      try {
        const mux = await getMuxStreamStatus(stream.muxStreamId);
        muxStatus = mux.status; // 'idle' | 'active' | 'disabled'
      } catch {}
    }

    res.json({
      streamStatus: await statusShownTo(req.user, stream),
      muxStatus,
      isPlayable: muxStatus === 'active',
      camera: cameraNews(stream),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/streams/:id/diagnostics — Lightweight stream diagnostics
streamRouter.get('/:id/diagnostics', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        status: true,
        muxStreamId: true,
        ingestMode: true,
        livekitRoomName: true,
        livekitEgressId: true,
        startedAt: true,
        viewerCount: true,
        peakViewers: true,
        creator: { select: { userId: true } },
      },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    await assertNotBlocked(req.user, stream.creator.userId);

    let muxStatus: string | null = null;
    if (stream.muxStreamId && isMuxConfigured()) {
      try {
        const mux = await getMuxStreamStatus(stream.muxStreamId);
        muxStatus = mux.status;
      } catch {}
    }

    const uptimeSeconds = stream.startedAt
      ? Math.floor((Date.now() - stream.startedAt.getTime()) / 1000)
      : 0;

    res.json({
      streamId: stream.id,
      status: await statusShownTo(req.user, stream),
      muxStatus,
      ingestMode: stream.ingestMode,
      hasEgress: !!stream.livekitEgressId,
      hasRoom: !!stream.livekitRoomName,
      uptimeSeconds,
      viewerCount: stream.viewerCount,
      peakViewers: stream.peakViewers,
      latencyMode: 'low',
    });
  } catch (err) {
    next(err);
  }
});

// Create stream with Mux RTMP ingest (creators only)
streamRouter.post(
  '/',
  authenticate,
  requireRole('CREATOR', 'ADMIN'),
  bookOnce,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = createStreamSchema.parse(req.body);
      const creator = await prisma.creatorProfile.findUnique({
        where: { userId: req.user!.userId },
      });
      if (!creator) throw new AppError(403, 'Creator profile required');
      // Now or booked for later, this hands out a key that can go on air.
      await assertMayBeOnAir(req.user!.userId);

      if (!isMuxConfigured()) {
        throw new AppError(503, 'Mux is not configured — streaming unavailable');
      }

      // Create Mux live stream
      logger.info('Creating Mux live stream');
      const muxStream = await createMuxLiveStream(data.title, data.latencyMode as LatencyMode, data.reconnectWindow);
      logger.info(`Mux stream created: id=${muxStream.muxStreamId}, playbackId=${muxStream.playbackId}, hasKey=${!!muxStream.streamKey}`);

      const stream = await prisma.stream.create({
        data: {
          creatorId: creator.id,
          title: data.title,
          description: data.description,
          category: data.category,
          streamType: data.streamType as any,
          scheduledFor: data.scheduledFor ? new Date(data.scheduledFor) : undefined,
          // Recurrence only makes sense on a scheduled show
          recurrenceRule: data.scheduledFor ? data.recurrenceRule : undefined,
          muxStreamId: muxStream.muxStreamId,
          muxPlaybackId: muxStream.playbackId,
          muxStreamKey: muxStream.streamKey,
          ingestMode: 'rtmp',
        },
      });

      res.status(201).json({
        stream,
        streamKey: muxStream.streamKey,
        rtmpUrl: muxStream.rtmpUrl,
        playbackId: muxStream.playbackId,
      });
    } catch (err) {
      next(err);
    }
  }
);

const showEnded = () => new AppError(409, 'This show has ended.');

/** A recorder normally has its picture within a few seconds. */
const PICTURE_WAIT_MS = 25_000;

/**
 * Our layout page answered, but no picture came out of it: start again on
 * LiveKit's built-in grid, so a fault in that page can't keep a show off air.
 */
export async function fallBackToGrid(streamId: string, egressId: string, streamKey: string): Promise<void> {
  const waiting = { id: streamId, livekitEgressId: egressId, status: { notIn: ['LIVE' as const, 'ENDED' as const, 'ARCHIVED' as const] } };
  if (!(await prisma.stream.count({ where: waiting })) || !(await egressIsStuck(egressId))) return;
  if (!(await peopleInRoom(streamId))?.length) return; // the host has gone
  logger.error(`Stream ${streamId}: no picture from the layout page, starting again on the built-in grid`);
  await stopEgress(egressId).catch(() => {});
  const next = await startRtmpEgress(streamId, MUX_RTMP_URL, streamKey);
  const { count } = await prisma.stream.updateMany({ where: waiting, data: { livekitEgressId: next } });
  if (!count) await stopEgress(next).catch(() => {}); // ended meanwhile
}

// Go live — marks stream as STARTING, Mux webhook will set LIVE when RTMP connects
streamRouter.post(
  '/:id/live',
  authenticate,
  requireRole('CREATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await prisma.stream.findUnique({
        where: { id: req.params.id },
        include: { creator: true },
      });
      if (!existing) throw new AppError(404, 'Stream not found');

      if (existing.creator.userId !== req.user!.userId) {
        throw new AppError(403, 'Not your stream');
      }

      await assertMayBeOnAir(req.user!.userId, { already: existing.status === 'LIVE' });

      // Asked again after the first answer was lost: it is on air, leave it there.
      if (existing.status === 'LIVE') return res.json({ stream: existing });
      // A host who comes back as their show ends must not book it again.
      if (existing.status === 'ENDED' || existing.status === 'ARCHIVED') throw showEnded();

      await openShows(req.user!.userId); // its key may still be closed from before they were 18

      const sid = req.params.id;
      // A booked show can be renamed as it starts.
      const { title } = z.object({ title: z.string().trim().min(1).max(100).optional() }).parse(req.body ?? {});
      logger.info(`Stream ${sid}: go-live request (mode=${existing.ingestMode})`);

      // For browser mode with LiveKit: start RTMP egress to Mux
      // Client calls this AFTER tracks are confirmed published + audio detected
      let egressId: string | undefined;
      if (existing.muxStreamKey && isLivekitConfigured() && !existing.livekitEgressId) {
        try {
          // Verify room has BOTH audio and video tracks
          const trackInfo = await verifyPublisherTracks(sid);

          logger.info(`Stream ${sid}: pre-egress check`, {
            roomName: sid,
            publisherIdentity: trackInfo.publisherIdentity,
            hasAudio: trackInfo.hasAudio,
            hasVideo: trackInfo.hasVideo,
            trackCount: trackInfo.trackCount,
            rtmpUrl: MUX_RTMP_URL,
            streamKeySuffix: existing.muxStreamKey.slice(-6),
          });

          if (!trackInfo.hasAudio || !trackInfo.hasVideo) {
            logger.error(`Stream ${sid}: missing tracks — audio=${trackInfo.hasAudio}, video=${trackInfo.hasVideo}`);
            return res.status(400).json({
              error: {
                message: !trackInfo.hasAudio
                  ? "We can't hear your mic. Check it's allowed, then try again."
                  : "We can't see your camera. Check it's allowed, then try again.",
              },
            });
          }

          logger.info(`Stream ${sid}: starting RTMP egress from LiveKit to Mux`);
          const layoutPage = await findLayoutPage();
          egressId = await startRtmpEgress(sid, MUX_RTMP_URL, existing.muxStreamKey, layoutPage);
          if (layoutPage) setTimeout(() => { fallBackToGrid(sid, egressId!, existing.muxStreamKey!).catch(() => {}); }, PICTURE_WAIT_MS).unref();
          logger.info(`Stream ${sid}: egress started successfully — ${egressId}`);
        } catch (err: any) {
          logger.error(`Stream ${sid}: EGRESS FAILED — ${err.message}`, { stack: err.stack });
          return res.status(500).json({
            error: { message: "Your show didn't start. Try again in a moment." },
          });
        }
      }

      // It stays SCHEDULED until the Mux webhook says video has arrived. It may
      // have ended, or already gone live, while the recorder was starting.
      const { count } = await prisma.stream.updateMany({
        where: { id: sid, status: { notIn: ['ENDED', 'ARCHIVED'] } },
        data: {
          title,
          livekitRoomName: egressId ? sid : undefined,
          ...(egressId ? { livekitEgressId: egressId } : {}),
        },
      });

      if (!count) {
        if (egressId) await stopEgress(egressId).catch(() => {});
        throw showEnded();
      }
      const stream = await prisma.stream.findUnique({ where: { id: sid } });

      logger.info(`Stream ${sid}: waiting for its picture, egress=${egressId || 'none'}`);
      res.json({ stream, egressId });
    } catch (err) {
      next(err);
    }
  }
);

// End stream
// mode=soft (default): complete Mux recording (adds EXT-X-ENDLIST) then disable
// End stream
streamRouter.post(
  '/:id/end',
  authenticate,
  requireRole('CREATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await prisma.stream.findUnique({
        where: { id: req.params.id },
        include: { creator: true },
      });
      if (!existing) throw new AppError(404, 'Stream not found');

      if (existing.creator.userId !== req.user!.userId) {
        throw new AppError(403, 'Not your stream');
      }

      if (existing.status === 'ENDED' || existing.status === 'ARCHIVED') {
        await closeSuite(existing.id).catch(() => {}); // nobody stays on camera in a show that is over
        return res.json({ stream: existing, alreadyEnded: true });
      }

      const stream = await endShow(existing);
      res.json({ stream });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/streams/:id/money-moments — Live earning prompts for creator
streamRouter.get('/:id/money-moments', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: req.params.id },
      select: { creatorId: true, creator: { select: { userId: true } } },
    });
    if (!stream) throw new AppError(404, 'Stream not found');
    if (stream.creator.userId !== req.user!.userId && req.user!.role !== 'ADMIN') {
      throw new AppError(403, 'Only the creator can view money moments');
    }

    const moments = await getMoneyMoments(req.params.id);
    res.json({ moments });
  } catch (err) {
    next(err);
  }
});
