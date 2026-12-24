import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth, requireRole } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { assertMayBeOnAir } from '../services/ageCheck';
import { isClosed } from '../services/closedAccounts';
import { generateGuestToken, isLivekitConfigured, layoutPageOn, showsGuests } from '../services/streaming/livekit';
import {
  buildCandidateList,
  manualSelect,
  weightedSelect,
  randomizedSelect,
} from '../services/suite/selectionEngine';
import {
  admitGuest, answerInvite, broadcastRoom, closeSuite, inviteGuests, leaveSuite, openSuite, removeGuest,
} from '../services/suite/guests';

export const suiteRouter = Router();
hideClosed(suiteRouter, { streamId: 'stream' });

/**
 * Verify the authenticated user owns the stream's creator profile.
 * Returns the suite or throws 403/404.
 */
async function verifySuiteOwnership(streamId: string, userId: string) {
  const suite = await prisma.suiteSession.findUnique({ where: { streamId } });
  if (!suite) throw new AppError(404, 'No suite for this stream');

  // Load the stream to verify creator ownership
  const stream = await prisma.stream.findUnique({
    where: { id: streamId },
    include: { creator: true },
  });
  if (!stream) throw new AppError(404, 'Stream not found');
  if (stream.creator.userId !== userId) {
    throw new AppError(403, 'Not your stream');
  }

  return suite;
}

// ─── POST /api/streams/:streamId/suite/open — Create Suite session ──

suiteRouter.post(
  '/:streamId/suite/open',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { maxGuests = 3, isPublic = false, minTier = 'VIP' } = z.object({
        maxGuests: z.number().min(1).max(3).optional(),
        isPublic: z.boolean().optional(),
        minTier: z.enum(['SUPPORTER', 'VIP', 'INNER_CIRCLE']).optional(),
      }).parse(req.body);

      const stream = await prisma.stream.findUnique({
        where: { id: req.params.streamId },
        include: { creator: true },
      });
      if (!stream) throw new AppError(404, 'Stream not found');
      if (stream.creator.userId !== req.user!.userId) {
        throw new AppError(403, 'Not your stream');
      }

      await assertMayBeOnAir(req.user!.userId, { already: stream.status === 'LIVE' });
      if (stream.status !== 'LIVE') throw new AppError(409, 'You can bring people on camera once your show is live.');
      if (!isLivekitConfigured()) throw new AppError(503, "Guests on camera aren't available right now.");

      // Guests are only seen when our own page draws the picture. A show that
      // started without it goes on as it is; changing it now would cut it off.
      const visible = await showsGuests(broadcastRoom(stream)).catch((err) => {
        logger.error(`Suite open: could not read the broadcast of ${stream.id}: ${err?.message || err}`);
        throw new AppError(503, "We couldn't check your show. Try again in a moment.");
      });
      if (!visible) throw new AppError(409, 'Guests can join from your next show.');

      const suite = await openSuite(stream, maxGuests, isPublic);

      // Build candidate list from subscribers
      const stats = await buildCandidateList(
        stream.creatorId,
        stream.id,
        suite.id,
        minTier as any,
      );

      logger.info(`Suite opened for stream ${stream.id}: ${stats.eligible} eligible / ${stats.total} total subscribers`);

      res.status(201).json({
        suite,
        candidates: stats,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /api/streams/:streamId/suite/candidates — Get eligible fans ──

suiteRouter.get(
  '/:streamId/suite/candidates',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const suite = await verifySuiteOwnership(req.params.streamId, req.user!.userId);

      const candidates = await prisma.suiteCandidate.findMany({
        where: { suiteId: suite.id, eligible: true },
        orderBy: { weightScore: 'desc' },
      });

      // Enrich with user info
      const userIds = candidates.map(c => c.userId);
      const users = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, displayName: true, username: true, avatarUrl: true },
      });
      const userMap = Object.fromEntries(users.map(u => [u.id, u]));

      res.json({
        candidates: candidates.map(c => ({
          ...c,
          user: userMap[c.userId],
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/select — Select fans ──

suiteRouter.post(
  '/:streamId/suite/select',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { mode, userIds, count } = z.object({
        mode: z.enum(['manual', 'weighted', 'randomized']),
        userIds: z.array(z.string()).optional(),
        count: z.number().min(1).max(3).optional(),
      }).parse(req.body);

      const suite = await verifySuiteOwnership(req.params.streamId, req.user!.userId);

      let selectedIds: string[];

      if (mode === 'manual') {
        if (!userIds || userIds.length === 0) {
          throw new AppError(400, 'userIds required for manual selection');
        }
        if (userIds.length > suite.maxGuests) {
          throw new AppError(400, `Max ${suite.maxGuests} guests allowed`);
        }
        await manualSelect(suite.id, userIds);
        selectedIds = userIds;
      } else if (mode === 'weighted') {
        selectedIds = await weightedSelect(suite.id, count || suite.maxGuests);
      } else {
        selectedIds = await randomizedSelect(suite.id, count || suite.maxGuests);
      }

      // Get user info for selected fans
      const selectedUsers = await prisma.user.findMany({
        where: { id: { in: selectedIds } },
        select: { id: true, displayName: true, username: true, avatarUrl: true },
      });

      res.json({ selected: selectedUsers, mode });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/invite — Send Suite invites ──

suiteRouter.post(
  '/:streamId/suite/invite',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userIds } = z.object({
        userIds: z.array(z.string()).min(1).max(3),
      }).parse(req.body);

      await verifySuiteOwnership(req.params.streamId, req.user!.userId);
      const invites = await inviteGuests(req.params.streamId, userIds);

      logger.info(`Suite invites sent: ${userIds.length} fans for stream ${req.params.streamId}`);
      res.json({ invites });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/invite-by-username — Direct invite ──

suiteRouter.post(
  '/:streamId/suite/invite-by-username',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { username } = z.object({
        username: z.string().min(1).max(30),
      }).parse(req.body);

      await verifySuiteOwnership(req.params.streamId, req.user!.userId);

      const user = await prisma.user.findUnique({
        where: { username },
        select: { id: true, displayName: true, username: true },
      });
      if (!user || (await isClosed(user.id))) throw new AppError(404, 'User not found');

      const [invite] = await inviteGuests(req.params.streamId, [user.id]);

      logger.info(`Suite direct invite sent to @${username} for stream ${req.params.streamId}`);
      res.json({ invite, user });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/respond — Accept/decline invite ──

suiteRouter.post(
  '/:streamId/suite/respond',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { accept } = z.object({ accept: z.boolean() }).parse(req.body);

      res.json(await answerInvite(req.params.streamId, req.user!.userId, accept));
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/join-token — Get LiveKit token ──

suiteRouter.post(
  '/:streamId/suite/join-token',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isLivekitConfigured()) throw new AppError(503, "Guests on camera aren't available right now.");
      const userId = req.user!.userId;
      const room = await admitGuest(req.params.streamId, userId);
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { displayName: true } });
      res.json({
        token: await generateGuestToken(room, userId, user.displayName),
        room,
        role: 'selected_guest',
        wsUrl: env.LIVEKIT_WS_URL,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/remove-guest — Remove a guest ──

suiteRouter.post(
  '/:streamId/suite/remove-guest',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userId } = z.object({ userId: z.string() }).parse(req.body);

      // Owners can take anyone off camera, in any show.
      if (req.user!.role !== 'ADMIN') await verifySuiteOwnership(req.params.streamId, req.user!.userId);
      await removeGuest(req.params.streamId, userId);

      logger.info(`Guest ${userId} taken off camera in stream ${req.params.streamId}`);
      res.json({ removed: true });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/leave — A guest goes off camera ──

suiteRouter.post(
  '/:streamId/suite/leave',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await leaveSuite(req.params.streamId, req.user!.userId);
      res.json({ left: true });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/streams/:streamId/suite/end — Everyone off camera, the show goes on ──

suiteRouter.post(
  '/:streamId/suite/end',
  authenticate,
  requireRole('CREATOR'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await verifySuiteOwnership(req.params.streamId, req.user!.userId);
      // Never delete the room here: it is the show itself.
      await closeSuite(req.params.streamId);

      logger.info(`Suite ended for stream ${req.params.streamId}`);
      res.json({ ended: true });
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /api/streams/:streamId/suite/status — Suite status (public) ──

suiteRouter.get(
  '/:streamId/suite/status',
  optionalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const suite = await prisma.suiteSession.findUnique({
        where: { streamId: req.params.streamId },
        include: { invites: { where: { status: { in: ['PENDING', 'ACCEPTED'] } }, orderBy: { sentAt: 'asc' } } },
      });
      // Tells the app this server puts guests in the show itself, so the host
      // gets the button. Off while shows go out in the built-in grid.
      const guestsOnCamera = isLivekitConfigured() && layoutPageOn();
      if (!suite) return res.json({ hasSuite: false, guestsOnCamera });

      const isOwner = !!req.user && !!(await prisma.stream.findFirst({
        where: { id: req.params.streamId, creator: { userId: req.user.userId } }, select: { id: true },
      }));
      const on = suite.invites.filter((i) => i.status === 'ACCEPTED' && i.joinedAt);
      const base = {
        hasSuite: true, guestsOnCamera, status: suite.status, isPublic: suite.isPublic,
        maxGuests: suite.maxGuests, currentGuests: on.length,
      };
      // Names only for the host, or when the host made it public.
      if (!isOwner && !suite.isPublic) return res.json(base);

      const holding = suite.invites.filter((i) => i.status === 'ACCEPTED' || i.expiresAt > new Date());
      const users = await prisma.user.findMany({
        where: { id: { in: holding.map((i) => i.userId) } },
        select: { id: true, displayName: true, username: true, avatarUrl: true },
      });
      res.json({
        ...base,
        participants: users.filter((u) => on.some((i) => i.userId === u.id)),
        ...(isOwner ? {
          guests: suite.status === 'ENDED' ? [] : holding.flatMap((i) => {
            const user = users.find((u) => u.id === i.userId);
            return user ? [{ ...user, state: i.status === 'PENDING' ? 'invited' : i.joinedAt ? 'on' : 'joining' }] : [];
          }),
        } : {}),
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /api/streams/:streamId/suite/my-invite — Check my invite status ──

suiteRouter.get(
  '/:streamId/suite/my-invite',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const suite = await prisma.suiteSession.findUnique({
        where: { streamId: req.params.streamId },
      });
      if (!suite || suite.status === 'ENDED') return res.json({ invited: false });

      const invite = await prisma.suiteInvite.findUnique({
        where: { suiteId_userId: { suiteId: suite.id, userId: req.user!.userId } },
      });

      res.json({
        invited: !!invite && !(invite.status === 'PENDING' && invite.expiresAt <= new Date()),
        invite,
      });
    } catch (err) {
      next(err);
    }
  }
);
