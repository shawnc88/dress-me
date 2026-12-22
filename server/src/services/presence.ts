import { prisma } from '../utils/prisma';

/** A viewer who has not pinged for this long is no longer in the room. */
export const STALE_MS = 45_000;

const fresh = () => ({ isActive: true, lastSeenAt: { gte: new Date(Date.now() - STALE_MS) } });

/** Most signed-in sessions one read looks at. */
const MAX_SESSIONS = 1000;

/**
 * Who is in a room right now: each signed-in person once however many screens
 * they have open, in order of arrival, never the host; guests as a number.
 * Every place that shows a count goes through here, so they all agree.
 */
export async function whoIsHere(streamId: string, hostUserId: string) {
  const [sessions, guests] = await Promise.all([
    prisma.viewerSession.findMany({
      where: { streamId, userId: { not: null }, ...fresh() },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
      take: MAX_SESSIONS,
    }),
    prisma.viewerSession.count({ where: { streamId, userId: null, ...fresh() } }),
  ]);
  const userIds = [...new Set(sessions.flatMap((s) => s.userId ?? []))].filter((id) => id !== hostUserId);
  return { userIds, guests };
}

/** How many people are in the room. A hidden account is not counted: nobody could find them. */
export async function countWatching(streamId: string, hostUserId: string): Promise<number> {
  const { userIds, guests } = await whoIsHere(streamId, hostUserId);
  const people = userIds.length
    ? await prisma.user.count({
        where: { id: { in: userIds }, hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } },
      })
    : 0;
  return people + guests;
}

/** Writes the true count on the show, and lifts its peak from that same number. */
export async function syncViewerCount(streamId: string): Promise<number> {
  const stream = await prisma.stream.findUnique({
    where: { id: streamId },
    select: { viewerCount: true, peakViewers: true, creator: { select: { userId: true } } },
  });
  if (!stream) return 0;
  const count = await countWatching(streamId, stream.creator.userId);
  if (count !== stream.viewerCount || count > stream.peakViewers) {
    await prisma.stream.updateMany({
      where: { id: streamId },
      data: { viewerCount: count, ...(count > stream.peakViewers ? { peakViewers: count } : {}) },
    });
  }
  return count;
}

let sweeping = false;

/**
 * Lists and profiles show the stored count, so it has to fall by itself when
 * people close the app without saying goodbye. Runs every 15 s; one small
 * query when nobody is live.
 */
export async function sweepViewerCounts(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const live = await prisma.stream.findMany({ where: { status: 'LIVE' }, select: { id: true }, take: 200 });
    if (!live.length) return;
    // leftAt stays empty: they may still ping their way back.
    await prisma.viewerSession.updateMany({
      where: { streamId: { in: live.map((s) => s.id) }, isActive: true, lastSeenAt: { lt: new Date(Date.now() - STALE_MS) } },
      data: { isActive: false },
    });
    for (const s of live) await syncViewerCount(s.id);
  } finally {
    sweeping = false;
  }
}
