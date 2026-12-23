import { prisma } from '../utils/prisma';
import { peopleWithPush, ringUser, sendPushToUser } from './pushNotifications';
import { logger } from '../utils/logger';
import { alertOwners } from './ownerAlerts';
import { ageStatus } from './ageCheck';
import { emitNotifications } from './notifications';
import {
  claimLiveAlert, didRing, IN_APP, isFirstLive, lateAtNight, LIVE_ALERT_TYPES, liveAlertData, LOUD_ALERT_EVERY_MS,
  preferencesAllow, RANG, RINGING, STRANGER_RINGS_PER_DAY, strangerLock,
} from './liveAlerts';
import { memberUserIds } from './streamAccess';
import { getBlockedUserIds, LISTED_PERSON } from '../utils/moderation';

// ─── Check if notification should be sent ───────────────────────

const DEDUPE_MS = 5 * 60 * 1000;

/**
 * Preferences, quiet hours, then dedupe: the same type to the same person at
 * most once per window. With a streamId the dedupe is about that room only, so
 * two creators close together are two alerts.
 */
async function shouldSend(
  userId: string,
  type: string,
  { streamId, windowMs = DEDUPE_MS }: { streamId?: string; windowMs?: number } = {},
): Promise<boolean> {
  const prefs = await prisma.notificationPreference.findUnique({ where: { userId } });
  if (!preferencesAllow(prefs, type)) return false;

  const recent = await prisma.notificationDelivery.findFirst({
    where: {
      userId,
      notificationType: type,
      sentAt: { gt: new Date(Date.now() - windowMs) },
      ...(streamId ? { data: { path: ['streamId'], equals: streamId } } : {}),
    },
  });
  return !recent;
}

// ─── Record delivery ────────────────────────────────────────────

async function recordDelivery(userId: string, type: string, title: string, body: string, data?: any) {
  await prisma.notificationDelivery.create({
    data: { userId, notificationType: type, title, body, data },
  });
}

// ─── Smart notification senders ─────────────────────────────────

// While the community is small, a live room is news for everyone, not only
// followers: phones ring, and people without phone alerts find it in their
// notifications list. Past this many phones (or this many people, for the
// list) it falls back to followers + RSVPs, so neither the noise nor the rows
// grow with the community.
const GO_LIVE_BROADCAST_MAX = 500;
const PUSHES_AT_ONCE = 20;

/**
 * Never tell the broadcaster about their own show, or anyone on either side of
 * a block. Owners get their own alert for every show (ownerAlerts), not this one.
 */
async function notForThem(creatorUserId: string | undefined): Promise<Set<string>> {
  const [owners, blocked] = await Promise.all([
    prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } }),
    getBlockedUserIds(creatorUserId),
  ]);
  const skip = new Set([...owners.map(o => o.id), ...blocked]);
  if (creatorUserId) skip.add(creatorUserId);
  return skip;
}

/**
 * Everyone who is not a fan but may hear about this live, and whether their
 * phones may ring. A members-only show is news for members: anyone else would
 * tap through to a locked door.
 */
async function strangersToTell(creatorId: string, streamType: string | undefined): Promise<{ ids: string[]; mayRing: boolean }> {
  if (streamType !== 'PUBLIC') return { ids: await memberUserIds(creatorId), mayRing: true };
  const [phones, people] = await Promise.all([
    peopleWithPush(),
    prisma.user.findMany({
      where: { ...LISTED_PERSON, deletedAt: null },
      select: { id: true },
      take: GO_LIVE_BROADCAST_MAX + 1,
    }),
  ]);
  const mayRing = phones.size <= GO_LIVE_BROADCAST_MAX;
  return {
    ids: [
      ...(mayRing ? phones : []),
      ...(people.length <= GO_LIVE_BROADCAST_MAX ? people.map(p => p.id) : []),
    ],
    mayRing,
  };
}

/** Do this for each, a few at a time. A slow one holds up only its own place. */
async function eachOf<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>) {
  const waiting = items.values();
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    for (const item of waiting) await work(item);
  }));
}

/**
 * Tell people that a creator is live.
 *
 * Fans (followers, and anyone who said yes to this show) are always rung.
 * Everyone else is rung for at most STRANGER_RINGS_PER_DAY creators a day and
 * never late at night; past that it is in the app only. Own switches and quiet
 * hours come first for everybody. A hidden creator reaches fans only, a deleted
 * one nobody.
 */
export async function notifyCreatorLive(creatorId: string, creatorName: string, streamTitle: string, streamId: string) {
  const [creator, stream] = await Promise.all([
    prisma.creatorProfile.findUnique({
      where: { id: creatorId },
      select: {
        userId: true,
        user: { select: { hiddenFromPublic: true, deletedAt: true, username: true, displayName: true, avatarUrl: true } },
      },
    }),
    prisma.stream.findUnique({ where: { id: streamId }, select: { streamType: true } }),
  ]);
  if (creator?.user.deletedAt) return;
  if (creator && (await ageStatus(creator.userId)) === 'under_18') return; // never on air, so never an alert

  // Followers + RSVP'd viewers (RSVP is a stronger commitment than a follow
  // and works without following), deduped.
  const follows = await prisma.userFollow.findMany({
    where: { creatorId },
    select: { followerId: true },
  });
  const rsvps = await prisma.streamRsvp.findMany({
    where: { streamId },
    select: { userId: true },
  }).catch(() => [] as { userId: string }[]);
  const followers = new Set(follows.map(f => f.followerId));
  const going = new Set(rsvps.map(r => r.userId));
  const fans = new Set([...followers, ...going]);

  const [others, skip] = await Promise.all([
    !creator || creator.user.hiddenFromPublic ? { ids: [], mayRing: false } : strangersToTell(creatorId, stream?.streamType),
    notForThem(creator?.userId),
  ]);
  const candidates = [...new Set([...fans, ...others.ids])].filter(id => !skip.has(id));

  // Follows and RSVPs can outlive an account, so check it still exists. Our own
  // house, test and review accounts hear only about people they follow.
  const [people, prefs, phones] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: candidates }, deletedAt: null, OR: [{ id: { in: [...fans] } }, LISTED_PERSON] },
      select: { id: true },
    }),
    prisma.notificationPreference.findMany({ where: { userId: { in: candidates } } }),
    peopleWithPush(candidates),
  ]);
  const prefsOf = new Map(prefs.map(p => [p.userId, p]));
  const wanted = people
    .map(p => p.id)
    .filter(id => preferencesAllow(prefsOf.get(id), 'creator_live'));
  if (wanted.length === 0) return;

  const live = liveAlertData(
    { id: streamId, title: streamTitle, creatorId },
    creator && { userId: creator.userId, ...creator.user },
    creatorName,
  );
  const cardFor = (userId: string, first: boolean) => {
    const firstLive = first && !fans.has(userId);
    return {
      userId,
      type: 'stream_live',
      title: firstLive ? 'New on Be With Me' : `${creatorName} is live now`,
      body: firstLive ? `${creatorName} is live for the first time. Come say hi.` : streamTitle || 'Live now',
      data: { ...live, follows: followers.has(userId), going: going.has(userId), firstLive },
    };
  };

  // A creator who starts three times in a quarter of an hour rings each phone
  // once and leaves one row in the list. The later lives only drop down in an
  // app that is open. Someone who said yes to this very show is always rung
  // for it, once.
  // The bell row and the record that they were told are saved together: one
  // without the other means a lost alert, or a second one on a reconnect.
  const claimed = await claimLiveAlert('fans', streamId, async (tx, since) => {
    // Asked again: they may have answered while we waited for the lock.
    if (creator && (await ageStatus(creator.userId, tx)) === 'under_18') return { rows: [], toRing: [], unlisted: [], first: false };
    const lately = await tx.notificationDelivery.findMany({
      where: {
        userId: { in: wanted },
        notificationType: { in: [...LIVE_ALERT_TYPES] },
        data: { path: ['creatorId'], equals: creatorId },
        sentAt: { gt: new Date(Math.min(since.getTime(), Date.now() - LOUD_ALERT_EVERY_MS)) },
      },
      select: { userId: true, notificationType: true, data: true, sentAt: true },
    });
    const already = new Set<string>();
    const rung = new Set<string>(); // rung by this creator in the last hours
    const rungForThis = new Set<string>();
    const listed = new Set<string>(); // has a row about them in the list from the last hours
    const listedForThis = new Set<string>();
    const toldFirst = new Set<string>(); // heard "for the first time" already, before a restart
    for (const d of lately) {
      const about = d.data as { streamId?: string; listed?: boolean; first?: boolean; stranger?: boolean } | null;
      const thisRoom = about?.streamId === streamId;
      if (thisRoom && d.sentAt > since) already.add(d.userId);
      if (about?.first && about.stranger) toldFirst.add(d.userId);
      if (d.sentAt.getTime() <= Date.now() - LOUD_ALERT_EVERY_MS) continue;
      const rang = didRing(d);
      if (rang) { rung.add(d.userId); if (thisRoom) rungForThis.add(d.userId); }
      if (rang || about?.listed) { listed.add(d.userId); if (thisRoom) listedForThis.add(d.userId); }
    }
    const fresh = wanted.filter(id => !already.has(id));
    if (fresh.length === 0) return { rows: [], toRing: [], unlisted: [], first: false };
    const first = await isFirstLive(tx, creatorId, streamId, since);

    const due = (id: string, had: Set<string>, hadForThis: Set<string>) => !had.has(id) || (going.has(id) && !hadForThis.has(id));
    const canRing = fresh.filter(id => phones.has(id) && due(id, rung, rungForThis));
    const loud = new Set(canRing.filter(id => fans.has(id)));
    const strangers = others.mayRing ? canRing.filter(id => !fans.has(id)) : [];
    if (strangers.length > 0 && !lateAtNight()) {
      // Counted under one lock for everybody, so creators who start at the
      // same moment cannot each see room for one more.
      await strangerLock(tx);
      const today = await tx.notificationDelivery.findMany({
        where: {
          userId: { in: strangers },
          notificationType: { in: [RANG, RINGING] },
          data: { path: ['stranger'], equals: true },
          sentAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
        select: { userId: true, notificationType: true, sentAt: true },
      });
      const rings = new Map<string, number>();
      for (const d of today.filter(didRing)) rings.set(d.userId, (rings.get(d.userId) ?? 0) + 1);
      for (const id of strangers) if ((rings.get(id) ?? 0) < STRANGER_RINGS_PER_DAY) loud.add(id);
    }

    const inList = new Set(fresh.filter(id => loud.has(id) || due(id, listed, listedForThis)));
    const cards = fresh.map(id => cardFor(id, first && !toldFirst.has(id)));
    const told = await tx.notificationDelivery.createManyAndReturn({
      data: cards.map(({ userId, title, body }) => ({
        userId,
        notificationType: loud.has(userId) ? RINGING : IN_APP,
        title,
        body,
        data: { streamId, creatorId, first, stranger: !fans.has(userId), listed: inList.has(userId) },
      })),
      select: { id: true, userId: true, notificationType: true, title: true, body: true },
    });
    const rows = await tx.notification.createManyAndReturn({ data: cards.filter(c => inList.has(c.userId)) });
    return { rows, toRing: told.filter(d => d.notificationType === RINGING), unlisted: cards.filter(c => !inList.has(c.userId)), first };
  }, creatorId);

  // Open apps first, then the phones. A push can take a second each, and the
  // drop-down must not wait in that line.
  emitNotifications([
    ...claimed.rows,
    ...claimed.unlisted.map(card => ({ ...card, id: `live-${streamId}-${Date.now()}`, isRead: true, createdAt: new Date() })),
  ]);
  // Each is written down as soon as it is known. A phone that did not take the
  // push was not rung: it must not use up one of the day's alerts, or keep the
  // next live quiet. The same goes for those a restart cut off.
  let rang = 0;
  await eachOf(claimed.toRing, PUSHES_AT_ONCE, async ({ id, userId, title, body }) => {
    const took = await ringUser(userId, { title, body, url: `/stream/${streamId}` }).catch(() => false);
    if (took) rang++;
    await prisma.notificationDelivery
      .updateMany({ where: { id }, data: { notificationType: took ? RANG : IN_APP } })
      .catch((err) => logger.error(`Smart push: could not record a ring: ${err.message}`));
  });
  logger.info(`Smart push: creator_live for ${creatorName}${claimed.first ? ' (first live)' : ''} rang ${rang}/${candidates.length}, listed ${claimed.rows.length}, dropped down only ${claimed.unlisted.length} (${fans.size} followers+rsvps)`);
}

// T-minus-15 reminder for scheduled shows. Swept every 5 minutes from
// index.ts: each stream sits in the [10m, 15m) window for exactly one sweep
// (the per-show dedup absorbs boundary double-hits and restarts). Only people
// who said yes to this show: a follower hears once, when it starts. Quiet
// hours honored via shouldSend. Recorded as its own type, so
// the reminder never uses up the real go-live alert.
const SOON_DEDUPE_MS = 10 * 60 * 1000;

export async function notifyShowsStartingSoon() {
  const now = Date.now();
  const upcoming = await prisma.stream.findMany({
    where: {
      status: 'SCHEDULED',
      scheduledFor: { gte: new Date(now + 10 * 60 * 1000), lt: new Date(now + 15 * 60 * 1000) },
    },
    select: { id: true, title: true, creatorId: true, category: true },
  });
  for (const s of upcoming) {
    const creator = await prisma.creatorProfile.findUnique({
      where: { id: s.creatorId },
      select: { userId: true, user: { select: { displayName: true, role: true } } },
    });
    if (creator && (await ageStatus(creator.userId)) === 'under_18') continue; // it can't start
    const name = creator?.user?.displayName || 'Your creator';
    void alertOwners({
      type: 'owner_show_soon',
      title: `${name} is due to go live in 15 minutes`,
      body: `${s.title}. You will get another alert when they start.`,
      path: `/class/${s.id}`,
      action: 'See the show',
      aboutUserId: creator?.userId,
      onceWithinMs: SOON_DEDUPE_MS,
    });
    const [rsvps, skip] = await Promise.all([
      prisma.streamRsvp.findMany({ where: { streamId: s.id }, select: { userId: true } }),
      notForThem(creator?.userId),
    ]);
    const recipients = rsvps.map(r => r.userId).filter(id => !skip.has(id));
    let sent = 0;
    for (const uid of recipients) {
      if (await shouldSend(uid, 'creator_live_soon', { streamId: s.id, windowMs: SOON_DEDUPE_MS })) {
        const title = `${name} is due to go live in 15 minutes`;
        const body = s.title;
        const url = `/class/${s.id}`; // landing works logged-out + flips to Join at go-live
        await sendPushToUser(uid, { title, body, url });
        await prisma.notification.create({
          data: { userId: uid, type: 'stream_live', title, body, data: { kind: 'soon', streamId: s.id, creatorId: s.creatorId } },
        }).catch(() => {});
        await recordDelivery(uid, 'creator_live_soon', title, body, { streamId: s.id });
        sent++;
      }
    }
    logger.info(`Smart push: T-15 reminder for "${s.title}" sent to ${sent}/${recipients.length}`);
  }
}

// The creator megaphone: one announcement to every follower + fan-club
// member — "special guest tonight 9pm 🔥". This is how scheduled rooms get
// filled. Capped at 1/day at the route layer so it stays a signal, not spam.
export async function notifyAnnouncement(creatorId: string, creatorName: string, text: string, username?: string) {
  const [follows, club] = await Promise.all([
    prisma.userFollow.findMany({ where: { creatorId }, select: { followerId: true } }),
    prisma.fanClubMember.findMany({ where: { creatorId }, select: { userId: true } }).catch(() => [] as { userId: string }[]),
  ]);
  const recipients = [...new Set([...follows.map(f => f.followerId), ...club.map(c => c.userId)])];
  let sent = 0;
  for (const uid of recipients) {
    if (await shouldSend(uid, 'announcement')) {
      const title = `📣 ${creatorName}`;
      const url = username ? `/profile/${username}` : '/';
      await sendPushToUser(uid, { title, body: text, url });
      await prisma.notification.create({
        data: { userId: uid, type: 'announcement', title, body: text, data: { creatorId } },
      }).catch(() => {});
      await recordDelivery(uid, 'announcement', title, text, { creatorId });
      sent++;
    }
  }
  logger.info(`Smart push: announcement from ${creatorName} sent to ${sent}/${recipients.length}`);
  return { sent, recipients: recipients.length };
}

export async function notifyCreatorReel(creatorId: string, creatorName: string, reelId: string, caption?: string) {
  const follows = await prisma.userFollow.findMany({
    where: { creatorId },
    select: { followerId: true },
  });

  let sent = 0;
  for (const f of follows) {
    if (await shouldSend(f.followerId, 'creator_reel')) {
      const title = `${creatorName} posted a new reel`;
      const body = caption || 'Check it out!';
      await sendPushToUser(f.followerId, { title, body, url: `/reels/${reelId}` });
      await recordDelivery(f.followerId, 'creator_reel', title, body, { reelId, creatorId });
      sent++;
    }
  }
  logger.info(`Smart push: creator_reel for ${creatorName} sent to ${sent}/${follows.length} followers`);
}

export async function notifyStreakReminder(userId: string, currentStreak: number) {
  if (!(await shouldSend(userId, 'streak_reminder'))) return;
  const title = `Don't lose your ${currentStreak}-day streak!`;
  const body = 'Open Be With Me to keep your streak alive';
  await sendPushToUser(userId, { title, body, url: '/' });
  await recordDelivery(userId, 'streak_reminder', title, body);
}

export async function notifyComebackAlert(userId: string, creatorName?: string) {
  if (!(await shouldSend(userId, 'comeback_alert'))) return;
  const title = 'We miss you!';
  const body = creatorName ? `${creatorName} has been going live. Come back and check it out!` : 'New reels and live streams are waiting for you';
  await sendPushToUser(userId, { title, body, url: '/' });
  await recordDelivery(userId, 'comeback_alert', title, body);
}

export async function notifyGiftReceived(userId: string, senderName: string, giftType: string, streamId: string) {
  if (!(await shouldSend(userId, 'gift'))) return;
  const title = `${senderName} sent you a ${giftType}!`;
  const body = 'Someone loved your stream';
  await sendPushToUser(userId, { title, body, url: `/stream/${streamId}` });
  await recordDelivery(userId, 'gift', title, body, { streamId });
}

export async function notifyNewFollower(userId: string, followerName: string) {
  if (!(await shouldSend(userId, 'follow'))) return;
  const title = `${followerName} followed you`;
  const body = 'You have a new follower!';
  await sendPushToUser(userId, { title, body, url: '/profile' });
  await recordDelivery(userId, 'follow', title, body);
}
