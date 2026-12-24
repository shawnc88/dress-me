import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { generateFeed } from '../services/feed/algorithm';
import { notifyNewFollower as notifyNewFollowerInApp } from '../services/notifications';
import { closedCreatorIds } from '../services/closedAccounts';

export const feedRouter = Router();

// GET /api/feed — Algorithmic feed
feedRouter.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Optional auth — feed works for anonymous users too
    const feed = await generateFeed(req.user?.userId ?? null);
    res.json({ feed });
  } catch (err) {
    next(err);
  }
});

// POST /api/feed/event — Track feed events
// The home feed's watch signals (they carry a contentId) belong to the ranking
// handler mounted after this router; this one used to answer first and reject
// every one of them, so the ranking never learned what anyone watched.
feedRouter.post('/event', (req: Request, _res: Response, next: NextFunction) => {
  next(req.body?.contentId ? 'router' : undefined);
});
feedRouter.post('/event', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { creatorId, streamId, event, meta } = req.body;

    if (!creatorId || !event) {
      return res.status(400).json({ error: 'creatorId and event are required' });
    }

    const validEvents = [
      'impression', 'view_start', 'view_3s', 'view_30s',
      'like', 'comment', 'follow', 'profile_open',
      'stream_join', 'tier_click', 'tier_subscribe',
      'skip', 'return_view',
    ];

    if (!validEvents.includes(event)) {
      return res.status(400).json({ error: `Invalid event. Must be one of: ${validEvents.join(', ')}` });
    }

    await prisma.feedEvent.create({
      data: {
        userId: req.user!.userId,
        creatorId,
        streamId: streamId || null,
        event,
        meta: meta || null,
      },
    });

    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/feed/follow — Follow a creator, or unfollow when already following.
// `follow` (optional) says which one is meant, so a screen that has not heard of
// a follow made somewhere else cannot undo it by accident.
feedRouter.post('/follow', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { creatorId, follow } = req.body;
    if (!creatorId) return res.status(400).json({ error: 'creatorId is required' });
    if ((await closedCreatorIds()).has(creatorId)) return res.status(404).json({ error: 'Creator not found' });

    const existing = await prisma.userFollow.findUnique({
      where: {
        followerId_creatorId: {
          followerId: req.user!.userId,
          creatorId,
        },
      },
    });

    if (typeof follow === 'boolean' && follow === !!existing) return res.json({ followed: follow });

    if (existing) {
      // Unfollow
      await prisma.userFollow.delete({ where: { id: existing.id } });

      // Track unfollow event
      await prisma.feedEvent.create({
        data: {
          userId: req.user!.userId,
          creatorId,
          event: 'skip', // unfollow is a signal to deprioritize
        },
      });

      return res.json({ followed: false });
    }

    // Follow
    const creatorProfile = await prisma.creatorProfile.findUnique({ where: { id: creatorId }, select: { userId: true } });
    if (!creatorProfile) return res.status(404).json({ error: 'Creator not found' });
    await prisma.userFollow.create({
      data: {
        followerId: req.user!.userId,
        creatorId,
      },
    });

    // Track follow event
    await prisma.feedEvent.create({
      data: {
        userId: req.user!.userId,
        creatorId,
        event: 'follow',
      },
    });

    // Notify creator of new follower
    const follower = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { displayName: true } });
    // Write the in-app bell row (Notification table) AND fire a push — the old
    // smartPush-only path never populated the bell, so follows were invisible.
    notifyNewFollowerInApp(creatorProfile.userId, follower?.displayName || 'Someone').catch(() => {});

    res.json({ followed: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/feed/following — Check if user follows specific creators
feedRouter.get('/following', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const follows = await prisma.userFollow.findMany({
      where: { followerId: req.user!.userId, creatorId: { notIn: [...(await closedCreatorIds())] } },
      select: { creatorId: true },
    });

    res.json({ following: follows.map((f) => f.creatorId) });
  } catch (err) {
    next(err);
  }
});
