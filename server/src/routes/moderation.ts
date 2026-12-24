import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { closedAccountsChanged, closedUserIds, isThere } from '../services/closedAccounts';
import { authenticate, authenticateEvenClosed } from '../middleware/auth';
import { logger } from '../utils/logger';
import { creatorIdToUserId } from '../utils/moderation';
import { cancelStripeBilling, endEntitlements } from '../services/accountRemoval';
import { eraseIdCheck } from '../services/payoutIdCheck';
import { sendModerationAlert } from '../services/email';
import { removeAcrossBlock } from '../services/suite/guests';

export const moderationRouter = Router();

// POST /api/moderation/report — Report a user or stream
moderationRouter.post('/report', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = z.object({
      targetUserId: z.string().optional(),
      targetCreatorId: z.string().optional(),
      targetStreamId: z.string().optional(),
      targetReelId: z.string().optional(),
      reason: z.enum(['harassment', 'explicit', 'illegal', 'spam', 'other']),
      details: z.string().max(1000).optional(),
    }).parse(req.body);

    // Content is keyed by CreatorProfile id in the client; reports are on User ids.
    let targetUserId = data.targetUserId || null;
    if (!targetUserId && data.targetCreatorId) {
      targetUserId = await creatorIdToUserId(data.targetCreatorId);
    }

    // A reel report carries no stream id; fold it into details for context.
    const details = [data.details, data.targetReelId ? `reelId=${data.targetReelId}` : null]
      .filter(Boolean)
      .join(' | ') || null;

    if (!targetUserId && !data.targetStreamId) {
      return res.status(400).json({ error: 'Must specify a target to report' });
    }

    const report = await prisma.report.create({
      data: {
        reporterId: req.user!.userId,
        targetUserId,
        targetStreamId: data.targetStreamId || null,
        reason: data.reason,
        details,
      },
    });

    // Notify the developer of flagged content (App Store Guideline 1.2).
    void sendModerationAlert('New content report', [
      `Reporter: ${req.user!.userId}`,
      `Reason: ${data.reason}`,
      targetUserId ? `Reported user: ${targetUserId}` : '',
      data.targetStreamId ? `Stream: ${data.targetStreamId}` : '',
      details ? `Details: ${details}` : '',
    ].filter(Boolean));

    res.status(201).json({ report: { id: report.id, status: report.status } });
  } catch (err) {
    next(err);
  }
});

// POST /api/moderation/block — Block a user (removes their content from the
// blocker's feed instantly and notifies the developer — App Store Guideline 1.2).
moderationRouter.post('/block', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z.object({
      userId: z.string().optional(),
      creatorId: z.string().optional(),
      reason: z.string().max(200).optional(),
    }).parse(req.body);

    // Content is keyed by CreatorProfile id in the client; blocks are on User ids.
    let userId = body.userId || null;
    if (!userId && body.creatorId) {
      userId = await creatorIdToUserId(body.creatorId);
    }
    if (!userId) {
      return res.status(400).json({ error: 'Must specify userId or creatorId' });
    }

    if (userId === req.user!.userId) {
      return res.status(400).json({ error: 'Cannot block yourself' });
    }
    if (!(await isThere(req.user, userId)) || !(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
      return res.status(404).json({ error: 'User not found' });
    }

    const existing = await prisma.userBlock.findUnique({
      where: {
        blockerId_blockedId: {
          blockerId: req.user!.userId,
          blockedId: userId,
        },
      },
    });

    if (existing) {
      // Unblock
      await prisma.userBlock.delete({ where: { id: existing.id } });
      return res.json({ blocked: false });
    }

    await prisma.userBlock.create({
      data: {
        blockerId: req.user!.userId,
        blockedId: userId,
      },
    });

    // They may be on camera together right now.
    await removeAcrossBlock(req.user!.userId, userId).catch((err) =>
      logger.error(`Block: could not check live shows: ${err?.message || err}`),
    );

    // Notify the developer of the block so flagged behavior can be reviewed.
    void sendModerationAlert('User blocked', [
      `Blocker: ${req.user!.userId}`,
      `Blocked user: ${userId}`,
      body.reason ? `Reason: ${body.reason}` : 'Reason: not specified',
    ]);

    res.json({ blocked: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/moderation/blocked — List blocked users
moderationRouter.get('/blocked', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const blocks = await prisma.userBlock.findMany({
      where: { blockerId: req.user!.userId, blockedId: { notIn: [...(await closedUserIds())] } },
      select: { blockedId: true, createdAt: true },
    });
    res.json({ blocked: blocks });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/moderation/account — Legacy account deletion endpoint.
// Kept for older mobile builds. Delegates to the same anonymization logic
// used by DELETE /api/users/me so both paths stay consistent.
moderationRouter.delete('/account', authenticateEvenClosed, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;

    const creator = await prisma.creatorProfile.findUnique({ where: { userId } });
    await cancelStripeBilling(userId, creator?.id);
    await endEntitlements(prisma, userId, creator?.id);

    const marker = `deleted_${userId.slice(-10)}_${Date.now().toString(36)}`;
    await prisma.user.update({
      where: { id: userId },
      data: {
        email: `${marker}@deleted.local`,
        username: marker.slice(0, 30),
        displayName: 'Deleted user',
        bio: null,
        avatarUrl: null,
        passwordHash: 'DELETED',
        deletedAt: new Date(),
        role: 'VIEWER',
        threadBalance: 0,
      },
    });
    await prisma.ageCheck.deleteMany({ where: { userId } }); // the birth date goes too
    closedAccountsChanged();

    if (creator) {
      await prisma.creatorProfile.update({
        where: { id: creator.id },
        data: { isLive: false, isOnboarded: false, category: 'deleted', socialLinks: null as any },
      });
      await prisma.stream.updateMany({
        where: { creatorId: creator.id, status: { in: ['LIVE', 'SCHEDULED'] } },
        data: { status: 'ENDED' },
      });
      // Reels would otherwise keep surfacing in feeds as "Deleted user" cards
      // (likes/comments cascade at the DB level).
      await prisma.reel.deleteMany({ where: { creatorId: creator.id } });
    }

    if (creator) void eraseIdCheck(creator.id); // Stripe may be down: tried again every hour
    logger.info(`Account anonymized (legacy route): userId=${userId}`);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});
