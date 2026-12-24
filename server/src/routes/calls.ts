import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { Call } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { hideClosed } from '../middleware/hideClosed';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createNotification } from '../services/notifications';
import { sendDirectMessage } from '../services/directMessages';
import { OFFICIAL_USERNAME } from '../services/welcome';
import { ageStatuses } from '../services/ageCheck';
import { isClosed } from '../services/closedAccounts';
import {
  isLivekitConfigured,
  createCallRoom,
  generateCallToken,
  countRoomParticipants,
  deleteRoom,
  removeFromRoom,
  callHasCamera,
  allowMicOnly,
} from '../services/streaming/livekit';

/**
 * Person-to-person voice and video calls.
 *
 * A call is a two-person LiveKit room. The ring travels over the socket (for
 * an open app) and as a push (for a closed one). Every call leaves one line in
 * the two people's message thread.
 */
export const callRouter = Router();
hideClosed(callRouter, { userId: 'user' });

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
  if (!callee || callee.username.startsWith('deleted_') || (await isClosed(calleeId))) return 'This account is no longer available.';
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

// No video with someone who said they are under 18. Only they are told why.
const NO_VIDEO_ME = 'Video calls are for people 18 and over. Voice calls still work.';
const NO_VIDEO_THEM = "This person can't take video calls.";

/**
 * What to tell `userId` when these two may not see each other, or null when
 * they may. A birth date nobody gave stops nothing.
 */
async function whyNoVideo(userId: string, otherId: string): Promise<string | null> {
  const ages = await ageStatuses([userId, otherId]);
  if (ages.get(userId) === 'under_18') return NO_VIDEO_ME;
  return ages.get(otherId) === 'under_18' ? NO_VIDEO_THEM : null;
}

const otherIn = (call: { callerId: string; calleeId: string }, userId: string) =>
  call.callerId === userId ? call.calleeId : call.callerId;

/**
 * End a call because `userId` may not be on video, with the right words for
 * each side. `quiet` = a voice call nobody had a camera on in: talk of video
 * would make no sense there, so the phones say only that it ended.
 */
async function endForNoVideo(call: Call, userId: string, quiet = false): Promise<void> {
  const reason = call.status === 'ACTIVE' ? 'ended' : call.callerId === userId ? 'canceled' : 'declined';
  await finishCall(call.id, reason, { userId, quiet });
}

/**
 * Someone just said they are under 18. Their video calls end, ringing or
 * answered. A voice call goes on with no camera on either side; when that can't
 * be made sure of, or a camera is already on, it ends as well.
 */
export async function stopVideoCalls(userId: string): Promise<void> {
  // Twice: a call can go from ringing to answered while the first look is under way.
  for (let look = 0; look < 2; look++) {
    const open = await prisma.call.findMany({
      where: { status: { in: ['RINGING', 'ACTIVE'] }, OR: [{ callerId: userId }, { calleeId: userId }] },
    });
    for (const call of open) {
      const camera = call.kind === 'video' || (await callHasCamera(call.roomName));
      if (camera === false) {
        // Before it is answered only the caller holds a pass to the room.
        const inRoom = call.status === 'ACTIVE' ? [call.callerId, call.calleeId] : [call.callerId];
        const off = await Promise.all(inRoom.map((id) => allowMicOnly(call.roomName, id)));
        if (off.every(Boolean)) {
          for (const id of inRoom) await emitTo([id], 'call:camera', { callId: call.id, noCamera: id === userId ? NO_VIDEO_ME : NO_VIDEO_THEM });
          continue;
        }
      }
      await endForNoVideo(call, userId, camera !== true);
    }
  }
}

/** Their account has just been closed: any call ends at once, and the other person hears only that it ended. */
export async function endCallsOf(userId: string): Promise<void> {
  for (let look = 0; look < 2; look++) { // twice, for the reason above
    const open = await prisma.call.findMany({
      where: { status: { in: ['RINGING', 'ACTIVE'] }, OR: [{ callerId: userId }, { calleeId: userId }] },
    });
    for (const call of open) await endForNoVideo(call, userId, true);
  }
}

/**
 * Close out a call, tell both phones, and leave the line in their thread.
 * `noVideoFor` = it ends because this person may not be on video.
 */
async function finishCall(callId: string, reason: EndReason, noVideoFor?: { userId: string; quiet: boolean }): Promise<void> {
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

  if (noVideoFor) {
    const { userId, quiet } = noVideoFor;
    const words = quiet ? { me: 'Call ended', them: 'Call ended' } : { me: NO_VIDEO_ME, them: NO_VIDEO_THEM };
    await emitTo([userId], 'call:ended', { callId, reason, message: words.me });
    await emitTo([otherIn(call, userId)], 'call:ended', { callId, reason, message: words.them });
    // Their pass was made when a camera was still allowed, so it has to go too.
    await removeFromRoom(call.roomName, userId);
  } else {
    await emitTo([call.callerId, call.calleeId], 'call:ended', { callId, reason });
  }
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
    if (!answered && reason !== 'declined' && !(await isClosed(call.callerId))) {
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
    const { userId } = req.user!;
    const no = (why: string) => res.json({ allowed: false, reason: why, video: { allowed: false, reason: why } });
    if (!isLivekitConfigured()) return no('Calls are not available right now.');
    const reason = await whyNotAllowed(userId, req.params.userId);
    if (reason) return no(reason);
    const noVideo = await whyNoVideo(userId, req.params.userId);
    res.json({ allowed: true, reason: null, video: { allowed: !noVideo, reason: noVideo } });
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
    if (kind === 'video') {
      const noVideo = await whyNoVideo(callerId, recipientId);
      if (noVideo) throw new AppError(403, noVideo);
    }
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
    // Asked once the call is on record: an answer given from here on finds it there and ends it.
    const noCamera = await whyNoVideo(callerId, recipientId);
    if (kind === 'video' && noCamera) {
      await prisma.call.updateMany({ where: { id: call.id, status: 'RINGING' }, data: { status: 'CANCELED', endedAt: new Date() } });
      throw new AppError(403, noCamera);
    }
    await createCallRoom(call.roomName);
    const token = await generateCallToken(call.roomName, callerId, caller.displayName || caller.username, !noCamera);
    const now = await prisma.call.findUnique({ where: { id: call.id }, select: { status: true } });
    if (now?.status !== 'RINGING') {
      deleteRoom(call.roomName).catch(() => {});
      throw new AppError(409, "The call couldn't connect. Try again.");
    }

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
      noCamera,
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

    const refuseVideo = async (status: 'RINGING' | 'ACTIVE') => {
      const why = call.kind === 'video' && (await whyNoVideo(userId, call.callerId));
      if (!why) return;
      await endForNoVideo({ ...call, status }, why === NO_VIDEO_ME ? userId : call.callerId);
      throw new AppError(403, why);
    };
    if (call.status === 'RINGING') await refuseVideo('RINGING');

    const claimed = await prisma.call.updateMany({
      where: { id: call.id, status: 'RINGING' },
      data: { status: 'ACTIVE', answeredAt: new Date() },
    });
    if (claimed.count === 0) throw new AppError(410, 'This call already ended.');
    const timer = ringTimers.get(call.id);
    if (timer) { clearTimeout(timer); ringTimers.delete(call.id); }

    const me = await prisma.user.findUnique({ where: { id: userId }, select: PERSON });
    await refuseVideo('ACTIVE'); // again, now that it counts as answered: they may have said so just now
    const noCamera = await whyNoVideo(userId, call.callerId);
    const token = await generateCallToken(call.roomName, userId, me?.displayName || me?.username || 'Guest', !noCamera);
    // The caller's phone stops ringing; the answerer's other devices stop too.
    await emitTo([call.callerId, call.calleeId], 'call:accepted', { callId: call.id });

    res.json({ token, noCamera, wsUrl: env.LIVEKIT_WS_URL });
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
