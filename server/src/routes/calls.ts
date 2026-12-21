import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createNotification } from '../services/notifications';
import { sendDirectMessage } from '../services/directMessages';
import { OFFICIAL_USERNAME } from '../services/welcome';
import {
  isLivekitConfigured,
  createCallRoom,
  generateCallToken,
  countRoomParticipants,
  deleteRoom,
} from '../services/streaming/livekit';

/**
 * Person-to-person voice and video calls.
 *
 * A call is a two-person LiveKit room. The ring travels over the socket (for
 * an open app) and as a push (for a closed one). Every call leaves one line in
 * the two people's message thread.
 */
export const callRouter = Router();

const RING_SECONDS = 40;
const PERSON = { id: true, username: true, displayName: true, avatarUrl: true } as const;

type CallKind = 'video' | 'audio';
type EndReason = 'ended' | 'declined' | 'missed' | 'canceled';

const ringTimers = new Map<string, NodeJS.Timeout>();

async function emitTo(userIds: string[], event: string, payload: unknown) {
  try {
    const { io } = await import('../index');
    for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
  } catch { /* socket layer not up: the clients poll */ }
}

function label(kind: string) {
  return kind === 'audio' ? 'voice call' : 'video call';
}

function durationText(seconds: number) {
  if (seconds < 60) return `${Math.max(1, seconds)} sec`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} hr ${m % 60} min`;
}

/**
 * Why `callerId` may not ring `calleeId`, or null when they may.
 * The rule: the other person has to have written back in your thread (or be
 * following you), has calls switched on, and neither of you blocked the other.
 */
async function whyNotAllowed(callerId: string, calleeId: string): Promise<string | null> {
  if (callerId === calleeId) return "You can't call yourself.";
  const callee = await prisma.user.findUnique({
    where: { id: calleeId },
    select: { id: true, username: true, allowCalls: true, creatorProfile: { select: { id: true } } },
  });
  if (!callee || callee.username.startsWith('deleted_')) return 'This account is no longer available.';
  if (callee.username === OFFICIAL_USERNAME) return "The Be With Me team account doesn't take calls.";

  const block = await prisma.userBlock.findFirst({
    where: { OR: [{ blockerId: callerId, blockedId: calleeId }, { blockerId: calleeId, blockedId: callerId }] },
    select: { id: true },
  });
  if (block) return "You can't call this person.";
  if (!callee.allowCalls) return 'This person has calls turned off.';

  const [id1, id2] = [callerId, calleeId].sort();
  const conv = await prisma.conversation.findUnique({
    where: { user1Id_user2Id: { user1Id: id1, user2Id: id2 } },
    select: { id: true },
  });
  const wroteBack = conv
    ? await prisma.directMessage.findFirst({
        where: { conversationId: conv.id, senderId: calleeId, type: 'text' },
        select: { id: true },
      })
    : null;
  if (wroteBack) return null;

  // Following is only stored toward creators, so this half of the rule
  // applies when the caller is one.
  const caller = await prisma.creatorProfile.findUnique({ where: { userId: callerId }, select: { id: true } });
  if (caller) {
    const follows = await prisma.userFollow.findUnique({
      where: { followerId_creatorId: { followerId: calleeId, creatorId: caller.id } },
      select: { id: true },
    });
    if (follows) return null;
  }
  return 'You can call once they message you back.';
}

/** Close out a call, tell both phones, and leave the line in their thread. */
async function finishCall(callId: string, reason: EndReason): Promise<void> {
  const timer = ringTimers.get(callId);
  if (timer) { clearTimeout(timer); ringTimers.delete(callId); }

  const call = await prisma.call.findUnique({ where: { id: callId } });
  if (!call || !['RINGING', 'ACTIVE'].includes(call.status)) return;

  const now = new Date();
  const status =
    reason === 'declined' ? 'DECLINED' : reason === 'missed' ? 'MISSED' : reason === 'canceled' ? 'CANCELED' : 'ENDED';
  // Only the first of two racing hang-ups gets to write the log line.
  const claimed = await prisma.call.updateMany({
    where: { id: callId, status: call.status },
    data: { status, endedAt: now },
  });
  if (claimed.count === 0) return;

  await emitTo([call.callerId, call.calleeId], 'call:ended', { callId, reason });
  deleteRoom(call.roomName).catch(() => {});

  const answered = call.status === 'ACTIVE' && call.answeredAt;
  const name = label(call.kind);
  const line = answered
    ? `${name.charAt(0).toUpperCase()}${name.slice(1)} · ${durationText(Math.round((now.getTime() - call.answeredAt!.getTime()) / 1000))}`
    : reason === 'declined'
      ? `Declined ${name}`
      : `Missed ${name}`;
  try {
    const { conv } = await sendDirectMessage({
      senderId: call.callerId,
      recipientId: call.calleeId,
      content: line,
      type: 'call',
      notify: false,
    });
    // A ring nobody answered is worth a lock-screen line; a finished call is not.
    if (!answered && reason !== 'declined') {
      const caller = await prisma.user.findUnique({ where: { id: call.callerId }, select: { displayName: true, username: true } });
      await createNotification({
        userId: call.calleeId,
        type: 'missed_call',
        title: caller?.displayName || caller?.username || 'Missed call',
        body: `Missed ${name}`,
        data: { conversationId: conv.id, callId },
        url: `/messages/${conv.id}`,
      });
    }
  } catch (err) {
    logger.error(`Call log line failed for ${callId}: ${(err as Error).message}`);
  }
}

/**
 * True when this person is ringing or on a call right now. Clears out calls
 * that were left open by a crashed app or a restart on the way.
 */
async function isBusy(userId: string): Promise<boolean> {
  const open = await prisma.call.findMany({
    where: { status: { in: ['RINGING', 'ACTIVE'] }, OR: [{ callerId: userId }, { calleeId: userId }] },
  });
  let busy = false;
  for (const c of open) {
    if (c.status === 'RINGING') {
      if (Date.now() - c.createdAt.getTime() > (RING_SECONDS + 5) * 1000) await finishCall(c.id, 'missed');
      else busy = true;
    } else if ((await countRoomParticipants(c.roomName)) === 0 && Date.now() - (c.answeredAt?.getTime() ?? 0) > 30_000) {
      await finishCall(c.id, 'ended');
    } else {
      busy = true;
    }
  }
  return busy;
}

function shape(call: { id: string; kind: string; status: string; createdAt: Date }) {
  return { id: call.id, kind: call.kind as CallKind, status: call.status, createdAt: call.createdAt };
}

// GET /api/calls/can-call/:userId — may I ring this person, and if not, why
callRouter.get('/can-call/:userId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isLivekitConfigured()) return res.json({ allowed: false, reason: 'Calls are not available right now.' });
    const reason = await whyNotAllowed(req.user!.userId, req.params.userId);
    res.json({ allowed: !reason, reason });
  } catch (err) {
    next(err);
  }
});

// GET /api/calls/ringing — a call ringing for me right now (the app was closed
// when it started, and a push brought me here)
callRouter.get('/ringing', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const call = await prisma.call.findFirst({
      where: {
        calleeId: req.user!.userId,
        status: 'RINGING',
        createdAt: { gte: new Date(Date.now() - RING_SECONDS * 1000) },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!call) return res.json({ call: null });
    const caller = await prisma.user.findUnique({ where: { id: call.callerId }, select: PERSON });
    res.json({ call: { ...shape(call), other: caller } });
  } catch (err) {
    next(err);
  }
});

// GET /api/calls/settings · PUT /api/calls/settings — let people call me, or not
callRouter.get('/settings', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { allowCalls: true } });
    res.json({ allowCalls: me?.allowCalls ?? true });
  } catch (err) {
    next(err);
  }
});

callRouter.put('/settings', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { allowCalls } = z.object({ allowCalls: z.boolean() }).parse(req.body);
    await prisma.user.update({ where: { id: req.user!.userId }, data: { allowCalls } });
    res.json({ allowCalls });
  } catch (err) {
    next(err);
  }
});

// POST /api/calls/start — ring someone
callRouter.post('/start', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { recipientId, kind } = z
      .object({ recipientId: z.string(), kind: z.enum(['video', 'audio']) })
      .parse(req.body);
    const callerId = req.user!.userId;
    if (!isLivekitConfigured()) throw new AppError(503, 'Calls are not available right now.');

    const reason = await whyNotAllowed(callerId, recipientId);
    if (reason) throw new AppError(403, reason);
    if (await isBusy(callerId)) throw new AppError(409, 'You are already on a call.');
    if (await isBusy(recipientId)) throw new AppError(409, 'They are on another call. Try again in a bit.');

    const [caller, callee] = await Promise.all([
      prisma.user.findUnique({ where: { id: callerId }, select: PERSON }),
      prisma.user.findUnique({ where: { id: recipientId }, select: PERSON }),
    ]);
    if (!caller || !callee) throw new AppError(404, 'Account not found');

    const call = await prisma.call.create({
      data: { callerId, calleeId: recipientId, kind, roomName: `call_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}` },
    });
    await createCallRoom(call.roomName);
    const token = await generateCallToken(call.roomName, callerId, caller.displayName || caller.username);

    await emitTo([recipientId], 'call:incoming', { call: { ...shape(call), other: caller } });
    const [id1, id2] = [callerId, recipientId].sort();
    const conv = await prisma.conversation.findUnique({
      where: { user1Id_user2Id: { user1Id: id1, user2Id: id2 } },
      select: { id: true },
    });
    createNotification({
      userId: recipientId,
      type: 'incoming_call',
      title: `${caller.displayName || caller.username} is calling you`,
      body: `Tap to answer the ${label(kind)}`,
      data: { callId: call.id, kind, conversationId: conv?.id },
      url: conv ? `/messages/${conv.id}` : '/messages',
    }).catch(() => {});

    const timer = setTimeout(() => { finishCall(call.id, 'missed').catch(() => {}); }, RING_SECONDS * 1000);
    timer.unref();
    ringTimers.set(call.id, timer);

    res.status(201).json({
      call: { ...shape(call), other: callee },
      token,
      wsUrl: env.LIVEKIT_WS_URL,
      ringSeconds: RING_SECONDS,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/calls/:id/accept — the person being called picks up
callRouter.post('/:id/accept', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const call = await prisma.call.findUnique({ where: { id: req.params.id } });
    if (!call || call.calleeId !== userId) throw new AppError(404, 'Call not found');

    const claimed = await prisma.call.updateMany({
      where: { id: call.id, status: 'RINGING' },
      data: { status: 'ACTIVE', answeredAt: new Date() },
    });
    if (claimed.count === 0) throw new AppError(410, 'This call already ended.');
    const timer = ringTimers.get(call.id);
    if (timer) { clearTimeout(timer); ringTimers.delete(call.id); }

    const me = await prisma.user.findUnique({ where: { id: userId }, select: PERSON });
    const token = await generateCallToken(call.roomName, userId, me?.displayName || me?.username || 'Guest');
    // The caller's phone stops ringing; the answerer's other devices stop too.
    await emitTo([call.callerId, call.calleeId], 'call:accepted', { callId: call.id });

    res.json({ token, wsUrl: env.LIVEKIT_WS_URL });
  } catch (err) {
    next(err);
  }
});

// POST /api/calls/:id/decline — the person being called says no
callRouter.post('/:id/decline', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const call = await prisma.call.findUnique({ where: { id: req.params.id } });
    if (!call || call.calleeId !== req.user!.userId) throw new AppError(404, 'Call not found');
    if (call.status === 'RINGING') await finishCall(call.id, 'declined');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/calls/:id/end — either person hangs up (or the caller gives up ringing)
callRouter.post('/:id/end', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const call = await prisma.call.findUnique({ where: { id: req.params.id } });
    if (!call || (call.callerId !== userId && call.calleeId !== userId)) throw new AppError(404, 'Call not found');
    const why = typeof req.body?.why === 'string' ? req.body.why.slice(0, 300) : '';
    if (why) logger.warn(`[calls] ${call.id} failed on ${call.callerId === userId ? 'caller' : 'callee'} side: ${why}`);
    if (call.status === 'RINGING') {
      await finishCall(call.id, call.callerId === userId ? 'canceled' : 'declined');
    } else if (call.status === 'ACTIVE') {
      await finishCall(call.id, 'ended');
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/calls/:id/note — a phone reports that its mic or camera would not
// start. The call carries on; this only leaves a line in the log.
callRouter.post('/:id/note', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const call = await prisma.call.findUnique({ where: { id: req.params.id } });
    if (!call || (call.callerId !== userId && call.calleeId !== userId)) throw new AppError(404, 'Call not found');
    const what = String(req.body?.what || '').slice(0, 20);
    const why = String(req.body?.why || '').slice(0, 300);
    logger.warn(`[calls] ${call.id} ${what} would not start on ${call.callerId === userId ? 'caller' : 'callee'} side: ${why}`);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
