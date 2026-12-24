import type { SuiteSession } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { AppError } from '../../middleware/error';
import { getBlockedUserIds } from '../../utils/moderation';
import { lockKey, type Tx } from '../paymentLedger';
import { canWatchStream } from '../streamAccess';
import { emitNotifications } from '../notifications';
import { ageStatus, assertMayBeOnAir } from '../ageCheck';
import { isClosed } from '../closedAccounts';
import { peopleInRoom, removeFromRoom } from '../streaming/livekit';

// Guests on camera. A guest is one more person in the host's own broadcast
// room, so the picture already going out picks them up. Two rules follow:
// nothing here may ever delete that room, or disconnect the host, because
// either one ends the show.

const INVITE_MS = 5 * 60 * 1000;

const showFields = {
  id: true, status: true, streamType: true, creatorId: true, livekitRoomName: true,
  creator: { select: { userId: true } },
} as const;

type Show = {
  id: string; status: string; streamType: string; creatorId: string; livekitRoomName: string | null;
  creator: { userId: string };
};

export const broadcastRoom = (show: { id: string; livekitRoomName: string | null }) => show.livekitRoomName || show.id;

/** One change at a time per show, so two accepts can't both take the last place. */
function locked<T>(streamId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockKey(tx, `suite:${streamId}`);
    return work(tx);
  }, { maxWait: 10_000, timeout: 15_000 });
}

/** The show and its open session, or a plain refusal. */
async function openSession(tx: Tx, streamId: string): Promise<{ show: Show; suite: SuiteSession }> {
  const [show, suite] = await Promise.all([
    tx.stream.findUnique({ where: { id: streamId }, select: showFields }),
    tx.suiteSession.findUnique({ where: { streamId } }),
  ]);
  if (!show || !suite) throw new AppError(404, 'Nobody is being invited on camera in this show.');
  if (show.status !== 'LIVE' || suite.status === 'ENDED') throw new AppError(409, "This show isn't taking guests right now.");
  return { show, suite };
}

/** Why this person may not be on camera in this show, or null when they may. */
async function whyNot(tx: Tx, show: Show, userId: string): Promise<'host' | 'gone' | 'blocked' | 'members' | null> {
  if (userId === show.creator.userId) return 'host';
  const user = await tx.user.findUnique({ where: { id: userId }, select: { role: true, deletedAt: true } });
  if (!user || user.deletedAt || (await isClosed(userId))) return 'gone';
  if ((await getBlockedUserIds(userId, tx)).has(show.creator.userId)) return 'blocked';
  return (await canWatchStream(show, { userId, role: user.role }, tx)) ? null : 'members';
}

const FOR_HOST = {
  host: "You're already on camera.",
  gone: "That person isn't here any more.",
  blocked: "This person can't join your show.",
  members: 'This show is for members. Only members can join you on camera.',
};
const FOR_GUEST = {
  host: 'Stay here. Your guests join you in this show.',
  gone: "You can't join this show.",
  blocked: "You can't join this show.",
  members: 'Only members can join this show.',
};

/** Holding a place: said yes, or has an invite that is still open. */
const holdsPlace = (now = new Date()) => ({
  OR: [{ status: 'ACCEPTED' as const }, { status: 'PENDING' as const, expiresAt: { gt: now } }],
});

/** Open the show for guests. Opening it again keeps whoever is already on. */
export function openSuite(show: Show, maxGuests: number, isPublic: boolean): Promise<SuiteSession> {
  return locked(show.id, async (tx) => {
    const was = await tx.suiteSession.findUnique({ where: { streamId: show.id } });
    const now = { livekitRoom: broadcastRoom(show), maxGuests, isPublic };
    return tx.suiteSession.upsert({
      where: { streamId: show.id },
      create: { streamId: show.id, creatorId: show.creatorId, ...now },
      update: was?.status === 'ENDED' ? { ...now, status: 'WAITING', startedAt: null, endedAt: null } : now,
    });
  });
}

export async function inviteGuests(streamId: string, userIds: string[]) {
  const ids = [...new Set(userIds)];
  const { invites, rows } = await locked(streamId, async (tx) => {
    const { show, suite } = await openSession(tx, streamId);
    for (const id of ids) {
      const no = await whyNot(tx, show, id);
      if (no) throw new AppError(no === 'host' ? 400 : no === 'gone' ? 404 : 403, FOR_HOST[no]);
      // Same words as a block: the host is not told why.
      if ((await ageStatus(id, tx)) === 'under_18') throw new AppError(403, FOR_HOST.blocked);
    }
    const holding = await tx.suiteInvite.findMany({ where: { suiteId: suite.id, ...holdsPlace() } });
    // Already on camera, or asked a moment ago: leave them as they are.
    const fresh = ids.filter((id) => !holding.some((h) => h.userId === id));
    if (holding.length + fresh.length > suite.maxGuests) {
      throw new AppError(409, `Up to ${suite.maxGuests} people can be on camera with you, counting open invites. Take someone off first.`);
    }
    const expiresAt = new Date(Date.now() + INVITE_MS);
    const open = { status: 'PENDING' as const, expiresAt, sentAt: new Date(), respondedAt: null, joinedAt: null };
    const made = [];
    for (const userId of fresh) {
      made.push(await tx.suiteInvite.upsert({
        where: { suiteId_userId: { suiteId: suite.id, userId } },
        update: open,
        create: { suiteId: suite.id, userId, expiresAt },
      }));
    }
    const host = await tx.user.findUnique({ where: { id: show.creator.userId }, select: { displayName: true } });
    const rows = await tx.notification.createManyAndReturn({
      data: fresh.map((userId) => ({
        userId,
        type: 'suite_invite',
        title: `${host?.displayName || 'The host'} wants you on camera`,
        body: 'Tap to go to the show. The invite is open for 5 minutes.',
        data: { suiteId: suite.id, streamId, expiresAt: expiresAt.toISOString() },
      })),
    });
    return { invites: [...holding.filter((h) => ids.includes(h.userId)), ...made], rows };
  });
  emitNotifications(rows);
  return invites;
}

export async function answerInvite(streamId: string, userId: string, accept: boolean) {
  return locked(streamId, async (tx) => {
    const suite = await tx.suiteSession.findUnique({ where: { streamId } });
    const invite = suite && (await tx.suiteInvite.findUnique({ where: { suiteId_userId: { suiteId: suite.id, userId } } }));
    if (!suite || !invite) throw new AppError(404, 'No invite found');
    if (invite.status === 'ACCEPTED' && accept) return { accepted: true, suiteRoom: suite.livekitRoom }; // answered twice
    if (invite.status !== 'PENDING' || invite.expiresAt <= new Date()) throw new AppError(400, 'This invite has ended.');
    if (!accept) {
      await tx.suiteInvite.update({ where: { id: invite.id }, data: { status: 'DECLINED', respondedAt: new Date() } });
      return { accepted: false };
    }
    const { show } = await openSession(tx, streamId);
    const no = await whyNot(tx, show, userId);
    if (no) throw new AppError(403, FOR_GUEST[no]);
    await assertMayBeOnAir(userId, { db: tx, where: 'on camera' }); // the invite stays open while they answer
    const on = await tx.suiteInvite.count({ where: { suiteId: suite.id, status: 'ACCEPTED' } });
    if (on >= suite.maxGuests) throw new AppError(409, 'All the places on camera are taken.');
    await tx.suiteInvite.update({ where: { id: invite.id }, data: { status: 'ACCEPTED', respondedAt: new Date() } });
    if (suite.status === 'WAITING') {
      await tx.suiteSession.update({ where: { id: suite.id }, data: { status: 'ACTIVE', startedAt: new Date() } });
    }
    return { accepted: true, suiteRoom: suite.livekitRoom };
  });
}

/**
 * The room a guest may connect to now. The host is always refused: LiveKit
 * keeps one connection per person, so a second one would end their show.
 */
export function admitGuest(streamId: string, userId: string): Promise<string> {
  return locked(streamId, async (tx) => {
    const { show, suite } = await openSession(tx, streamId);
    const no = await whyNot(tx, show, userId);
    if (no) throw new AppError(no === 'host' ? 409 : 403, FOR_GUEST[no]);
    const been = await tx.suiteInvite.findFirst({
      where: { suiteId: suite.id, userId, status: 'ACCEPTED', joinedAt: { not: null } }, select: { id: true },
    });
    await assertMayBeOnAir(userId, { db: tx, where: 'on camera', already: !!been }); // reconnecting is not a new start
    const { count } = await tx.suiteInvite.updateMany({
      where: { suiteId: suite.id, userId, status: 'ACCEPTED' },
      data: { joinedAt: new Date() },
    });
    if (!count) throw new AppError(403, 'Your invite has ended. The host can ask you again.');
    return broadcastRoom(show);
  });
}

/** Off camera now, and not back without a new invite. The sweep retries a failed disconnect. */
export async function removeGuest(streamId: string, userId: string): Promise<void> {
  const room = await locked(streamId, async (tx) => {
    const [show, suite] = await Promise.all([
      tx.stream.findUnique({ where: { id: streamId }, select: showFields }),
      tx.suiteSession.findUnique({ where: { streamId } }),
    ]);
    if (!show || !suite) throw new AppError(404, 'Nobody is on camera in this show.');
    if (userId === show.creator.userId) throw new AppError(400, 'That would end the show.');
    await tx.suiteInvite.updateMany({ where: { suiteId: suite.id, userId }, data: { status: 'REMOVED' } });
    return broadcastRoom(show);
  });
  await removeFromRoom(room, userId);
}

/** A guest left by themselves. Their place is free and they can be asked again. */
export async function leaveSuite(streamId: string, userId: string): Promise<void> {
  await prisma.suiteInvite.updateMany({
    where: { userId, status: 'ACCEPTED', suite: { streamId } },
    data: { status: 'EXPIRED' },
  });
}

/**
 * Everyone but the host goes off camera; the show carries on.
 * `disconnect: false` when the caller is about to close the room itself.
 */
export async function closeSuite(streamId: string, { disconnect = true } = {}): Promise<void> {
  const off = await locked(streamId, async (tx) => {
    const [show, suite] = await Promise.all([
      tx.stream.findUnique({ where: { id: streamId }, select: showFields }),
      tx.suiteSession.findUnique({ where: { streamId } }),
    ]);
    if (!show || !suite || suite.status === 'ENDED') return null;
    const on = await tx.suiteInvite.findMany({ where: { suiteId: suite.id, status: 'ACCEPTED' }, select: { userId: true } });
    await tx.suiteInvite.updateMany({ where: { suiteId: suite.id, status: { in: ['PENDING', 'ACCEPTED'] } }, data: { status: 'EXPIRED' } });
    await tx.suiteSession.update({ where: { id: suite.id }, data: { status: 'ENDED', endedAt: new Date() } });
    return { room: broadcastRoom(show), guests: on.map((i) => i.userId).filter((id) => id !== show.creator.userId) };
  });
  if (off && disconnect) await Promise.all(off.guests.map((id) => removeFromRoom(off.room, id)));
}

/** A block was just made: neither may stay on camera in the other's show. */
export async function removeAcrossBlock(a: string, b: string): Promise<void> {
  const open = await prisma.suiteSession.findMany({
    where: { status: { not: 'ENDED' }, invites: { some: { userId: { in: [a, b] }, status: { in: ['PENDING', 'ACCEPTED'] } } } },
    select: { streamId: true, creatorId: true },
  });
  for (const { streamId, creatorId } of open) {
    const host = (await prisma.creatorProfile.findUnique({ where: { id: creatorId }, select: { userId: true } }))?.userId;
    if (host === a) await removeGuest(streamId, b);
    else if (host === b) await removeGuest(streamId, a);
  }
}

// ─── The sweep ────────────────────────────────────────────────────

const GONE_MS = 60_000;
/** Time to answer the phone's camera question before a place is given up. */
const NEVER_CAME_MS = 2 * 60_000;
/** A guest's token opens the door for 10 minutes, so keep watching that long. */
const TOKEN_MS = 11 * 60_000;

const missingSince = new Map<string, number>();
let sweeping = false;

/**
 * Every 15 s: whoever is in a broadcast without a place goes, a guest who
 * dropped out gives up theirs, and guests never keep a show on air after the
 * host is gone. When LiveKit can't say who is there, nothing changes.
 */
export async function sweepGuests(now = Date.now()): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const suites = await prisma.suiteSession.findMany({
      where: { OR: [{ status: { not: 'ENDED' } }, { endedAt: { gt: new Date(now - TOKEN_MS) } }] },
      include: { invites: { where: { status: 'ACCEPTED' } } },
    });
    const seen = new Set<string>();
    /** How long this one has been missing, starting now. */
    const missing = (key: string) => {
      seen.add(key);
      if (!missingSince.has(key)) missingSince.set(key, now);
      return now - missingSince.get(key)!;
    };
    for (const suite of suites) {
      try {
        await sweepOne(suite, missing);
      } catch (err: any) {
        logger.warn(`Guest sweep: show ${suite.streamId}: ${err?.message || err}`);
        // Unknown this time round, so every minute being counted starts again.
        for (const key of [...seen]) if (key.startsWith(suite.id)) seen.delete(key);
      }
    }
    for (const key of missingSince.keys()) if (!seen.has(key)) missingSince.delete(key);
  } finally {
    sweeping = false;
  }
}

async function sweepOne(
  suite: SuiteSession & { invites: { id: string; userId: string; joinedAt: Date | null }[] },
  missing: (key: string) => number,
): Promise<void> {
  const { streamId } = suite;
  const show = await prisma.stream.findUnique({ where: { id: streamId }, select: showFields });
  if (!show) return;
  const open = suite.status !== 'ENDED';
  if (open && show.status !== 'LIVE') await closeSuite(streamId);

  const people = await peopleInRoom(broadcastRoom(show));
  if (!people) throw new Error('nobody could be counted');
  const host = show.creator.userId;

  let staying: string[] = [];
  if (open && show.status === 'LIVE') {
    if (!people.includes(host) && missing(`${suite.id}:host`) >= GONE_MS) {
      logger.info(`Show ${streamId}: host gone for a minute, guests taken off camera`);
      await closeSuite(streamId);
    } else {
      const blocked = await getBlockedUserIds(host);
      const gone = new Set((await prisma.user.findMany({
        where: { id: { in: suite.invites.map((i) => i.userId) }, deletedAt: { not: null } }, select: { id: true },
      })).map((u) => u.id));
      for (const { userId, joinedAt } of suite.invites) {
        if (blocked.has(userId) || gone.has(userId)) await removeGuest(streamId, userId);
        else if (!people.includes(userId) && missing(`${suite.id}:${userId}`) >= (joinedAt ? GONE_MS : NEVER_CAME_MS)) await leaveSuite(streamId, userId);
      }
      // Read again: someone may have said yes since this round started.
      staying = (await prisma.suiteInvite.findMany({ where: { suiteId: suite.id, status: 'ACCEPTED' }, select: { userId: true } })).map((i) => i.userId);
    }
  }
  for (const id of people) {
    if (id !== host && !staying.includes(id)) await removeFromRoom(broadcastRoom(show), id);
  }
}
