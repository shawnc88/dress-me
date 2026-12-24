import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { isPlus } from '../services/plus';
import {
  PIN_DURATION_MS,
  PIN_PER_DAY,
  getActivePin,
  pinsUsedToday,
  scheduleUnpin,
} from '../services/pins';

export const pinRouter = Router();
hideClosed(pinRouter, { id: 'stream' });

// ─── Chat pin — mounted at /api/streams (after streamRouter) ─────────────
// `/:id/pin` cannot collide with streamRouter's `/:id`, so this rides the
// same mount point the way suiteRouter already does.

// GET /api/streams/:id/pin — whatever is pinned right now (for a late joiner)
pinRouter.get('/:id/pin', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json((await getActivePin(req.params.id)) || { pin: null, message: null });
  } catch (err) {
    next(err);
  }
});

// POST /api/streams/:id/pin — 1/day/member, 60 s
pinRouter.post('/:id/pin', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { messageId } = z.object({ messageId: z.string() }).parse(req.body ?? {});
    const userId = req.user!.userId;
    const streamId = req.params.id;

    // Entitlement first — never spend a quota check on a non-member.
    if (!(await isPlus(userId))) {
      throw new AppError(403, 'Pinning a message is a Plus perk.').withCode('PLUS_REQUIRED');
    }

    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      select: { id: true, status: true },
    });
    if (!stream || stream.status !== 'LIVE') {
      throw new AppError(400, 'Stream not found or not live');
    }

    const message = await prisma.chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, streamId: true, userId: true, content: true, createdAt: true, isDeleted: true },
    });
    if (!message || message.streamId !== streamId || message.isDeleted) {
      throw new AppError(404, 'Message not found');
    }
    // You pin YOUR message. Pinning someone else's would be a moderation
    // tool, not a perk.
    if (message.userId !== userId) {
      throw new AppError(403, 'You can only pin your own message.').withCode('NOT_YOUR_MESSAGE');
    }

    const used = await pinsUsedToday(userId);
    if (used >= PIN_PER_DAY) {
      throw new AppError(429, 'You’ve used today’s pin. Another one tomorrow.').withCode('PIN_QUOTA', {
        pinsLeftToday: 0,
        resetsAt: new Date(Date.UTC(
          new Date().getUTCFullYear(),
          new Date().getUTCMonth(),
          new Date().getUTCDate() + 1,
        )).toISOString(),
      });
    }

    const expiresAt = new Date(Date.now() + PIN_DURATION_MS);
    const pin = await prisma.chatPin.create({
      data: { streamId, userId, messageId, expiresAt },
    });

    const author = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, avatarUrl: true },
    });

    const payload = {
      pin: {
        id: pin.id,
        streamId,
        userId,
        messageId,
        expiresAt: expiresAt.toISOString(),
        createdAt: pin.createdAt.toISOString(),
      },
      message: {
        id: message.id,
        content: message.content,
        createdAt: message.createdAt,
        username: author?.username ?? null,
        displayName: author?.displayName ?? null,
        avatarUrl: author?.avatarUrl ?? null,
      },
    };

    try {
      const { io } = await import('../index');
      io.to(`stream:${streamId}`).emit('chat:pinned', payload);
    } catch (err: any) {
      logger.warn(`Pin emit failed (${pin.id}): ${err?.message || err}`);
    }
    scheduleUnpin(streamId, pin.id, expiresAt);

    logger.info(`Chat pin: ${pin.id} user=${userId} stream=${streamId}`);
    res.status(201).json({ ...payload, pinsLeftToday: Math.max(0, PIN_PER_DAY - used - 1) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/streams/:id/pin/:pinId — creator, moderator/admin, or owner
pinRouter.delete('/:id/pin/:pinId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pin = await prisma.chatPin.findUnique({ where: { id: req.params.pinId } });
    if (!pin || pin.streamId !== req.params.id) throw new AppError(404, 'Pin not found');

    const stream = await prisma.stream.findUnique({
      where: { id: pin.streamId },
      select: { creator: { select: { userId: true } } },
    });
    const me = req.user!;
    const allowed =
      pin.userId === me.userId ||
      stream?.creator?.userId === me.userId ||
      me.role === 'MODERATOR' ||
      me.role === 'ADMIN';
    if (!allowed) throw new AppError(403, 'Not allowed');

    await prisma.chatPin.delete({ where: { id: pin.id } });
    try {
      const { io } = await import('../index');
      io.to(`stream:${pin.streamId}`).emit('chat:unpinned', { pinId: pin.id });
    } catch {}

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
