import { prisma } from '../utils/prisma';
import { sendPushToUser } from './pushNotifications';
import { logger } from '../utils/logger';
import { alertOwners } from './ownerAlerts';
import { ageStatus } from './ageCheck';
import { emitNotifications } from './notifications';
import { claimLiveAlert, liveAlertData, LOUD_ALERT_EVERY_MS, preferencesAllow } from './liveAlerts';
import { getBlockedUserIds } from '../utils/moderation';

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

// While the community is small, a live room is news for everyone: every
// person with the app installed hears about it, not only followers. Past
// this many installed devices it falls back to followers + RSVPs so it never
// turns into spam at scale.
const GO_LIVE_BROADCAST_MAX_DEVICES = 500;
const PUSHES_AT_ONCE = 10;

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

export async function notifyCreatorLive(creatorId: string, creatorName: string, streamTitle: string, streamId: string) {
  const creator = await prisma.creatorProfile.findUnique({
    where: { id: creatorId },
    select: {
      userId: true,
      user: { select: { hiddenFromPublic: true, username: true, displayName: true, avatarUrl: true } },
    },
  });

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

  // Everyone else with the app installed. Skipped for hidden (test/review)
  // accounts, whose rooms should not page real people.
  const everyone = new Set<string>();
  if (creator && !creator.user.hiddenFromPublic) {
    const devices = await prisma.pushDevice.findMany({
      where: { isActive: true },
      select: { userId: true },
      distinct: ['userId'],
    });
    if (devices.length <= GO_LIVE_BROADCAST_MAX_DEVICES) {
      devices.forEach(d => everyone.add(d.userId));
    }
  }

  const skip = await notForThem(creator?.userId);
  const candidates = [...new Set([...fans, ...everyone])].filter(id => !skip.has(id));

  // Follows and RSVPs can outlive an account, so check it still exists.
  const [people, prefs] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: candidates }, deletedAt: null }, select: { id: true } }),
    prisma.notificationPreference.findMany({ where: { userId: { in: candidates } } }),
  ]);
  const prefsOf = new Map(prefs.map(p => [p.userId, p]));
  const wanted = people.map(p => p.id).filter(id => preferencesAllow(prefsOf.get(id), 'creator_live'));

  const body = streamTitle || 'Live now';
  const live = liveAlertData(
    { id: streamId, title: streamTitle, creatorId },
    creator && { userId: creator.userId, ...creator.user },
    creatorName,
  );
  const titleFor = (id: string) => (fans.has(id) ? `${creatorName} is live now` : `${creatorName} just went live`);

  const cardFor = (userId: string) => ({
    userId,
    type: 'stream_live',
    title: titleFor(userId),
    body,
    data: { ...live, follows: followers.has(userId), going: going.has(userId) },
  });

  // A creator who starts three times in a quarter of an hour rings each phone
  // once. The later lives only drop down in an app that is open. Someone who
  // said yes to this very show is always rung for it, once.
  // The bell row and the record that they were told are saved together: one
  // without the other means a lost alert, or a second one on a reconnect.
  const { rows, quiet } = wanted.length === 0 ? { rows: [], quiet: [] as string[] } : await claimLiveAlert('fans', streamId, async (tx, since) => {
    const [told, rung] = await Promise.all([
      tx.notificationDelivery.findMany({
        where: {
          userId: { in: wanted },
          notificationType: { in: ['creator_live', 'creator_live_in_app'] },
          data: { path: ['streamId'], equals: streamId },
          sentAt: { gt: since },
        },
        select: { userId: true },
      }),
      tx.notificationDelivery.findMany({
        where: {
          userId: { in: wanted },
          notificationType: { in: ['creator_live'] },
          data: { path: ['creatorId'], equals: creatorId },
          sentAt: { gt: new Date(Date.now() - LOUD_ALERT_EVERY_MS) },
        },
        select: { userId: true, data: true },
      }),
    ]);
    const already = new Set(told.map(d => d.userId));
    const rungLately = new Set(rung.map(d => d.userId));
    const rungForThis = new Set(rung.filter(d => (d.data as { streamId?: string } | null)?.streamId === streamId).map(d => d.userId));
    const fresh = wanted.filter(id => !already.has(id));
    const isLoud = (id: string) => !rungLately.has(id) || (going.has(id) && !rungForThis.has(id));
    const loud = fresh.filter(isLoud);
    const quiet = fresh.filter(id => !isLoud(id));
    if (fresh.length === 0) return { rows: [], quiet };
    await tx.notificationDelivery.createMany({
      data: fresh.map(userId => ({
        userId,
        notificationType: isLoud(userId) ? 'creator_live' : 'creator_live_in_app',
        title: titleFor(userId),
        body,
        data: { streamId, creatorId },
      })),
    });
    return { rows: await tx.notification.createManyAndReturn({ data: loud.map(cardFor) }), quiet };
  }, creatorId);

  // Open apps first, then the phones. A push can take a second each, and the
  // drop-down must not wait in that line.
  emitNotifications([
    ...rows,
    ...quiet.map(userId => ({ ...cardFor(userId), id: `live-${streamId}-${Date.now()}`, isRead: true, createdAt: new Date() })),
  ]);
  for (let i = 0; i < rows.length; i += PUSHES_AT_ONCE) {
    await Promise.allSettled(
      rows.slice(i, i + PUSHES_AT_ONCE).map(row =>
        sendPushToUser(row.userId, { title: row.title, body, url: `/stream/${streamId}` }),
      ),
    );
  }
  logger.info(`Smart push: creator_live for ${creatorName} rang ${rows.length}/${candidates.length}, in-app only ${quiet.length} (${fans.size} followers+rsvps, ${everyone.size} installed)`);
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

// ─── Playbook reminders ────────────────────────────────────────

export async function notifyPlaybookReminder(userId: string, taskType: 'live' | 'reel', taskTitle: string, cta: string) {
  const type = taskType === 'live' ? 'creator_live' : 'creator_reel';
  if (!(await shouldSend(userId, type))) return;
  const title = taskType === 'live' ? 'Go live now — your best time!' : 'Post your reel today';
  const body = cta || taskTitle;
  const url = taskType === 'live' ? '/dashboard/go-live' : '/create-reel';
  await sendPushToUser(userId, { title, body, url });
  await recordDelivery(userId, `playbook_${taskType}`, title, body);
}

/** Run daily: sends playbook reminders to all creators with tasks for today */
export async function sendPlaybookReminders() {
  const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const today = dayNames[new Date().getUTCDay()];

  // Only send on playbook days
  if (!['MONDAY', 'WEDNESDAY', 'FRIDAY'].includes(today)) return;

  // Get Monday of current week
  const now = new Date();
  const dayNum = now.getUTCDay();
  const diff = dayNum === 0 ? -6 : 1 - dayNum;
  const weekStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff));

  const playbooks = await prisma.weeklyPlaybook.findMany({
    where: { weekStart },
    include: { creator: { include: { user: true } } },
  });

  let sent = 0;
  for (const pb of playbooks) {
    const tasks = pb.tasks as any[];
    const completedIds = pb.completedIds as string[];

    // Find today's incomplete live/reel tasks
    const todayTasks = tasks.filter(
      (t: any) => t.day === today && (t.type === 'live' || t.type === 'reel') && !completedIds.includes(t.id)
    );

    for (const task of todayTasks) {
      await notifyPlaybookReminder(pb.creator.userId, task.type, task.title, task.cta);
      sent++;
    }
  }

  logger.info(`Playbook reminders: sent ${sent} notifications for ${today}`);

  // Goal-based notifications (Thursday/Saturday — nudge towards weekly targets)
  if (['THURSDAY', 'SATURDAY'].includes(today)) {
    await sendGoalReminders(weekStart);
  }
}

/** Send goal-proximity push notifications to creators close to their weekly targets */
async function sendGoalReminders(weekStart: Date) {
  const creators = await prisma.creatorProfile.findMany({
    where: { isOnboarded: true },
    include: { user: true },
  });

  let sent = 0;
  for (const creator of creators) {
    const liveCount = await prisma.stream.count({
      where: { creatorId: creator.id, startedAt: { gte: weekStart }, status: { in: ['ENDED', 'ARCHIVED', 'LIVE'] } },
    });
    const reelCount = await prisma.reel.count({
      where: { creatorId: creator.id, createdAt: { gte: weekStart } },
    });

    // "You're close to your weekly goal" — 2/3 lives or 2/3 reels
    if (liveCount === 2) {
      if (await shouldSend(creator.userId, 'streak_reminder')) {
        const title = 'One more live to hit your weekly goal!';
        const body = `You've done ${liveCount}/3 lives this week. Go live once more to crush it!`;
        await sendPushToUser(creator.userId, { title, body, url: '/dashboard/go-live' });
        await recordDelivery(creator.userId, 'playbook_goal', title, body);
        sent++;
      }
    }
    if (reelCount === 2) {
      if (await shouldSend(creator.userId, 'streak_reminder')) {
        const title = 'One more reel to complete your week!';
        const body = `${reelCount}/3 reels done. Post one more and you've nailed it!`;
        await sendPushToUser(creator.userId, { title, body, url: '/create-reel' });
        await recordDelivery(creator.userId, 'playbook_goal', title, body);
        sent++;
      }
    }

    // Achievement unlock — all goals hit
    if (liveCount >= 3 && reelCount >= 3) {
      if (await shouldSend(creator.userId, 'streak_reminder')) {
        const title = 'Weekly goals CRUSHED!';
        const body = '3 lives + 3 reels this week. You\'re in the top tier of creators.';
        await sendPushToUser(creator.userId, { title, body, url: '/dashboard/playbook' });
        await recordDelivery(creator.userId, 'playbook_goal', title, body);
        sent++;
      }
    }
  }
  logger.info(`Goal reminders: sent ${sent} notifications`);
}
