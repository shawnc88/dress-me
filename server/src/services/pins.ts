import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

// ─── Plus perk P5: priority chat pin ─────────────────────────────────────
// One free pin per member per UTC day, 60 seconds on screen. UTC (not the
// viewer's zone) so the quota is a server fact a client cannot shift by
// changing its clock or its timezone.

export const PIN_DURATION_MS = 60_000;
export const PIN_PER_DAY = 1;

export function utcDayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function pinsUsedToday(userId: string, now = new Date()): Promise<number> {
  try {
    return await prisma.chatPin.count({
      where: { userId, createdAt: { gte: utcDayStart(now) } },
    });
  } catch {
    return 0;
  }
}

/** What `/api/plus/me.pinsLeftToday` reports. Non-members have no pin. */
export async function pinsLeftToday(userId: string, plus: boolean, now = new Date()): Promise<number> {
  if (!plus) return 0;
  return Math.max(0, PIN_PER_DAY - (await pinsUsedToday(userId, now)));
}

/** Tell the room the pin came down. Scheduled at pin time; idempotent. */
export function scheduleUnpin(streamId: string, pinId: string, expiresAt: Date) {
  const delay = Math.max(0, expiresAt.getTime() - Date.now());
  const timer = setTimeout(async () => {
    try {
      const { io } = await import('../index');
      io.to(`stream:${streamId}`).emit('chat:unpinned', { pinId });
    } catch (err: any) {
      logger.warn(`Unpin emit failed (${pinId}): ${err?.message || err}`);
    }
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

/** The pin currently on screen in this room, if any. */
export async function getActivePin(streamId: string) {
  const pin = await prisma.chatPin.findFirst({
    where: { streamId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!pin) return null;
  const [message, user] = await Promise.all([
    prisma.chatMessage.findUnique({
      where: { id: pin.messageId },
      select: { id: true, content: true, createdAt: true, type: true },
    }),
    prisma.user.findUnique({
      where: { id: pin.userId },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    }),
  ]);
  return {
    pin: {
      id: pin.id,
      streamId: pin.streamId,
      userId: pin.userId,
      messageId: pin.messageId,
      expiresAt: pin.expiresAt.toISOString(),
      createdAt: pin.createdAt.toISOString(),
    },
    message: message
      ? {
          id: message.id,
          content: message.content,
          createdAt: message.createdAt,
          username: user?.username ?? null,
          displayName: user?.displayName ?? null,
          avatarUrl: user?.avatarUrl ?? null,
        }
      : null,
  };
}
