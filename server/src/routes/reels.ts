import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, requireRole, optionalAuth } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { AppError } from '../middleware/error';
import { createMuxUpload, getMuxUploadStatus, getMuxAssetPlaybackId, isMuxConfigured } from '../services/streaming/mux';
import { logger } from '../utils/logger';
import { notifyReelLike, notifyReelComment } from '../services/notifications';
import { withReelHearts } from '../services/hearts';
import { getBlockedCreatorIds, getBlockedUserIds, getHiddenCreatorIds } from '../utils/moderation';

export const reelRouter = Router();
hideClosed(reelRouter, { id: 'reel' });

// Resolve a reel's owning user id (reel.creatorId is a CreatorProfile id).
async function reelOwnerUserId(reelId: string): Promise<string | null> {
  const reel = await prisma.reel.findUnique({ where: { id: reelId }, select: { creatorId: true } });
  if (!reel) return null;
  const profile = await prisma.creatorProfile.findUnique({ where: { id: reel.creatorId }, select: { userId: true } });
  return profile?.userId ?? null;
}

// POST /api/reels/upload — Get Mux direct upload URL
reelRouter.post('/upload', authenticate, requireRole('CREATOR', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isMuxConfigured()) throw new AppError(503, 'Video upload not available');
    const upload = await createMuxUpload();
    logger.info(`Reel upload created: ${upload.uploadId}`);
    res.json(upload);
  } catch (err) {
    next(err);
  }
});

// GET /api/reels/upload/:uploadId/status — Poll upload status
reelRouter.get('/upload/:uploadId/status', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status, assetId } = await getMuxUploadStatus(req.params.uploadId);

    let playbackId: string | null = null;
    let duration: number | null = null;
    let assetStatus = 'waiting';

    if (assetId) {
      const asset = await getMuxAssetPlaybackId(assetId);
      playbackId = asset.playbackId;
      duration = asset.duration;
      assetStatus = asset.status;
    }

    res.json({ uploadStatus: status, assetId, assetStatus, playbackId, duration });
  } catch (err) {
    next(err);
  }
});

// GET /api/reels — Latest reels (paginated)
reelRouter.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { limit = '20', cursor } = req.query;

    // Hide blocked creators' reels instantly (App Store Guideline 1.2), and
    // curated-out accounts (hiddenFromPublic) from every public list.
    const [blockedCreatorIds, hiddenCreatorIds] = await Promise.all([
      getBlockedCreatorIds((req as any).user?.userId),
      getHiddenCreatorIds(),
    ]);
    const excludedCreatorIds = [...new Set([...blockedCreatorIds, ...hiddenCreatorIds])];

    const reels = await prisma.reel.findMany({
      take: Number(limit),
      ...(cursor ? { cursor: { id: cursor as string }, skip: 1 } : {}),
      ...(excludedCreatorIds.length > 0 ? { where: { creatorId: { notIn: excludedCreatorIds } } } : {}),
      orderBy: { createdAt: 'desc' },
    });

    // Fetch creators
    const creatorIds = [...new Set(reels.map(r => r.creatorId))];
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: creatorIds } },
      include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
    const creatorMap = new Map(creators.map(c => [c.id, c]));

    const enriched = reels.map(r => ({
      ...r,
      creator: creatorMap.get(r.creatorId)?.user || null,
    }));

    const nextCursor = reels.length === Number(limit) ? reels[reels.length - 1].id : null;

    res.json({ reels: await withReelHearts(enriched, req.user?.userId), nextCursor });
  } catch (err) {
    next(err);
  }
});

// GET /api/reels/suggested — Algorithm-driven feed
reelRouter.get('/suggested', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.userId;
    const { limit = '20' } = req.query;

    // Hide blocked creators' reels instantly (App Store Guideline 1.2), and
    // curated-out accounts (hiddenFromPublic) from every public list.
    const [blockedCreatorIds, hiddenCreatorIds] = await Promise.all([
      getBlockedCreatorIds(userId),
      getHiddenCreatorIds(),
    ]);
    const excludedCreatorIds = [...new Set([...blockedCreatorIds, ...hiddenCreatorIds])];

    // Fetch recent reels with engagement data
    const reels = await prisma.reel.findMany({
      take: 100,
      orderBy: { createdAt: 'desc' },
      where: {
        createdAt: { gt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }, // last 7 days
        ...(excludedCreatorIds.length > 0 ? { creatorId: { notIn: excludedCreatorIds } } : {}),
      },
    });

    // Get engagement data if user is logged in
    let seenReelIds = new Set<string>();
    if (userId) {
      const engagements = await prisma.reelEngagement.findMany({
        where: { userId, reelId: { in: reels.map(r => r.id) } },
        select: { reelId: true },
      });
      seenReelIds = new Set(engagements.map(e => e.reelId));
    }

    // Score each reel
    const now = Date.now();
    const scored = reels.map(reel => {
      const ageHours = (now - reel.createdAt.getTime()) / (1000 * 60 * 60);
      const recencyBoost = Math.max(0, 100 - ageHours * 2); // decays over ~50 hours
      const engagementScore =
        reel.viewsCount * 1 +
        reel.likesCount * 3 +
        reel.commentsCount * 4 +
        reel.sharesCount * 5;
      const newCreatorBoost = reel.viewsCount < 100 ? 50 : 0;
      const seenPenalty = seenReelIds.has(reel.id) ? -200 : 0;

      return {
        reel,
        score: engagementScore + recencyBoost + newCreatorBoost + seenPenalty,
      };
    });

    // Sort by score, take top N
    scored.sort((a, b) => b.score - a.score);
    const topReels = scored.slice(0, Number(limit)).map(s => s.reel);

    // Enrich with creator data
    const creatorIds = [...new Set(topReels.map(r => r.creatorId))];
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: creatorIds } },
      include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
    const creatorMap = new Map(creators.map(c => [c.id, c]));

    const enriched = topReels.map(r => ({
      ...r,
      creator: creatorMap.get(r.creatorId)?.user || null,
    }));

    res.json({ reels: await withReelHearts(enriched, userId) });
  } catch (err) {
    next(err);
  }
});

// GET /api/reels/:id — Single reel (deep link / share target)
// NOTE: declared AFTER '/suggested' so the literal route isn't shadowed by ':id'.
reelRouter.get('/:id', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reel = await prisma.reel.findUnique({ where: { id: req.params.id } });
    if (!reel) throw new AppError(404, 'Reel not found');
    if (req.user?.role !== 'ADMIN' && (await getBlockedCreatorIds(req.user?.userId)).has(reel.creatorId)) throw new AppError(404, 'Reel not found');

    const creatorProfile = await prisma.creatorProfile.findUnique({
      where: { id: reel.creatorId },
      include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });

    const [withHearts] = await withReelHearts([reel], req.user?.userId);
    res.json({ reel: { ...withHearts, creator: creatorProfile?.user || null } });
  } catch (err) {
    next(err);
  }
});

// POST /api/reels — Create a reel (creators only)
reelRouter.post(
  '/',
  authenticate,
  requireRole('CREATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = z.object({
        videoUrl: z.string().url(),
        muxPlaybackId: z.string().optional(),
        muxAssetId: z.string().optional(),
        thumbnailUrl: z.string().url().optional(),
        caption: z.string().max(500).optional(),
        category: z.string().max(40).optional(),
        // Library music only — arbitrary URLs would let anyone inject audio.
        musicTrackUrl: z.string().url().startsWith('https://assets.mixkit.co/music/').optional(),
        musicTrackTitle: z.string().max(60).optional(),
        hashtags: z.array(z.string().max(50)).max(10).default([]),
        duration: z.number().int().positive().optional(),
      }).parse(req.body);

      const creator = await prisma.creatorProfile.findUnique({
        where: { userId: req.user!.userId },
      });
      if (!creator) throw new AppError(403, 'Creator profile required');

      const reel = await prisma.reel.create({
        data: {
          creatorId: creator.id,
          videoUrl: data.videoUrl,
          muxAssetId: data.muxAssetId,
          muxPlaybackId: data.muxPlaybackId,
          thumbnailUrl: data.thumbnailUrl,
          caption: data.caption,
          category: data.category,
          musicTrackUrl: data.musicTrackUrl,
          musicTrackTitle: data.musicTrackTitle,
          hashtags: data.hashtags.map(t => t.toLowerCase().replace(/^#/, '')),
          duration: data.duration,
        },
      });

      res.status(201).json({ reel });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/reels/:id — Remove a reel (owner or admin).
// Likes/comments cascade at the DB level.
reelRouter.delete('/:id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ownerId = await reelOwnerUserId(req.params.id);
    if (ownerId === null) throw new AppError(404, 'Reel not found');

    if (ownerId !== req.user!.userId && req.user!.role !== 'ADMIN') {
      throw new AppError(403, 'You can only delete your own reels');
    }

    await prisma.reel.delete({ where: { id: req.params.id } });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/reels/:id/like — Toggle like
reelRouter.post('/:id/like', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reelId = req.params.id;
    const userId = req.user!.userId;

    const existing = await prisma.reelLike.findUnique({
      where: { reelId_userId: { reelId, userId } },
    });

    if (existing) {
      await prisma.reelLike.delete({ where: { id: existing.id } });
      await prisma.reel.update({ where: { id: reelId }, data: { likesCount: { decrement: 1 } } });
      res.json({ liked: false });
    } else {
      await prisma.reelLike.create({ data: { reelId, userId } });
      await prisma.reel.update({ where: { id: reelId }, data: { likesCount: { increment: 1 } } });

      // Notify the reel owner (in-app bell + push), never self
      const ownerId = await reelOwnerUserId(reelId);
      if (ownerId && ownerId !== userId) {
        const liker = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true } });
        notifyReelLike(ownerId, liker?.displayName || 'Someone', reelId).catch(() => {});
      }

      res.json({ liked: true });
    }
  } catch (err) {
    next(err);
  }
});

// POST /api/reels/:id/comment — Add comment
reelRouter.post('/:id/comment', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = z.object({ content: z.string().min(1).max(500) }).parse(req.body);

    const comment = await prisma.reelComment.create({
      data: {
        reelId: req.params.id,
        userId: req.user!.userId,
        content: data.content,
      },
    });

    await prisma.reel.update({
      where: { id: req.params.id },
      data: { commentsCount: { increment: 1 } },
    });

    // Notify the reel owner (in-app bell + push), never self
    const ownerId = await reelOwnerUserId(req.params.id);
    if (ownerId && ownerId !== req.user!.userId) {
      const commenter = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { displayName: true } });
      notifyReelComment(ownerId, commenter?.displayName || 'Someone', req.params.id).catch(() => {});
    }

    res.status(201).json({ comment });
  } catch (err) {
    next(err);
  }
});

// GET /api/reels/:id/comments — Get comments
reelRouter.get('/:id/comments', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const blocked = [...(await getBlockedUserIds(req.user?.userId))];
    const rows = await prisma.reelComment.findMany({
      where: { reelId: req.params.id, userId: { notIn: blocked } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const userIds = [...new Set(rows.map(c => c.userId))];
    const users = await prisma.user.findMany({
      where: {
        id: { in: userIds },
        username: { not: { startsWith: 'deleted_' } },
        // A hidden account still sees what it wrote itself.
        OR: [{ hiddenFromPublic: false }, ...(req.user ? [{ id: req.user.userId }] : [])],
      },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const userMap = new Map(users.map(u => [u.id, u]));

    const enriched = rows.flatMap(c => {
      const user = userMap.get(c.userId);
      return user ? [{ ...c, user }] : [];
    });

    res.json({ comments: enriched });
  } catch (err) {
    next(err);
  }
});

// POST /api/reels/:id/view — Track view
reelRouter.post('/:id/view', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await prisma.reel.update({
      where: { id: req.params.id },
      data: { viewsCount: { increment: 1 } },
    });

    const userId = (req as any).user?.userId;
    if (userId) {
      const watchTimeMs = z.number().int().min(0).max(300000).optional().parse(req.body?.watchTimeMs) || 0;
      await prisma.reelEngagement.upsert({
        where: { reelId_userId: { reelId: req.params.id, userId } },
        update: {
          watchTimeMs: { increment: watchTimeMs },
          completed: watchTimeMs > 10000,
        },
        create: {
          reelId: req.params.id,
          userId,
          watchTimeMs,
          completed: watchTimeMs > 10000,
        },
      });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/reels/:id/share — Increment share count
reelRouter.post('/:id/share', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await prisma.reel.update({
      where: { id: req.params.id },
      data: { sharesCount: { increment: 1 } },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
