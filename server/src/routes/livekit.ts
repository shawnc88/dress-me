import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { assertMayBeOnAir } from '../services/ageCheck';
import { beingEnded } from '../services/cameraWatch';
import { openShows } from '../services/birthDate';
import { generatePublisherToken, isLivekitConfigured, keepRoomOpen } from '../services/streaming/livekit';

export const livekitRouter = Router();

const tokenSchema = z.object({
  streamId: z.string().min(1),
});

// Generate a LiveKit publisher token for a browser-mode stream
livekitRouter.post(
  '/token',
  authenticate,
  requireRole('CREATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isLivekitConfigured()) {
        throw new AppError(503, 'LiveKit is not configured');
      }

      const { streamId } = tokenSchema.parse(req.body);

      const stream = await prisma.stream.findUnique({
        where: { id: streamId },
        include: { creator: true },
      });

      if (!stream) throw new AppError(404, 'Stream not found');
      if (stream.creator.userId !== req.user!.userId) {
        throw new AppError(403, 'Not your stream');
      }
      // Coming back to a live that is already on air is not a new start.
      await assertMayBeOnAir(req.user!.userId, { already: stream.status === 'LIVE' });
      if (stream.status === 'SCHEDULED') await openShows(req.user!.userId);
      const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
      if (stream.status === 'ENDED' || stream.status === 'ARCHIVED' || beingEnded(stream)) throw new AppError(409, 'This show has ended.');
      await keepRoomOpen(stream.livekitRoomName || streamId);
      const token = await generatePublisherToken(
        stream.livekitRoomName || streamId,
        req.user!.userId,
        user?.displayName || 'Creator',
      );

      res.json({
        token,
        wsUrl: env.LIVEKIT_WS_URL,
      });
    } catch (err) {
      next(err);
    }
  },
);
