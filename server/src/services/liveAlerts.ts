import { prisma } from '../utils/prisma';
import { lockKey, type Tx } from './paymentLedger';

// What a "someone is live" notification carries, so the drop-down can draw the
// card without another request. No playback id here: these rows outlive the
// live and the reader's access, so the card asks GET /streams/:id/preview.

export interface LiveAlertCreator {
  userId?: string;
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
}

export interface LiveAlertData {
  kind: 'live';
  streamId: string;
  streamTitle: string;
  creatorId: string;
  creatorUserId?: string;
  creatorUsername: string | null;
  creatorName: string;
  creatorAvatarUrl: string | null;
  /** The creator's first live ever, told to someone who does not follow them. */
  firstLive?: boolean;
}

/** A link only. A photo stored as raw data must never ride in a row or a socket. */
export function avatarLink(value: string | null | undefined): string | null {
  return value && /^(https?:\/\/|\/)/.test(value) && value.length <= 2000 ? value : null;
}

export function liveAlertData(
  stream: { id: string; title?: string | null; creatorId: string },
  creator: LiveAlertCreator | null | undefined,
  fallbackName: string,
): LiveAlertData {
  return {
    kind: 'live',
    streamId: stream.id,
    streamTitle: stream.title || '',
    creatorId: stream.creatorId,
    creatorUserId: creator?.userId,
    creatorUsername: creator?.username || null,
    creatorName: creator?.displayName || creator?.username || fallbackName,
    creatorAvatarUrl: avatarLink(creator?.avatarUrl),
  };
}

// A room can go live more than once on the same stream key: a drop and
// reconnect is the same live, coming back after a real break is a new one.
export const SAME_LIVE_MS = 30 * 60 * 1000;
const LONGEST_LIVE_MS = 12 * 60 * 60 * 1000;

/** Alerts sent after this moment were about the live that is on now. */
export function thisLiveSince(lastEndedAt: Date | null | undefined, now = Date.now()): Date {
  const ended = lastEndedAt?.getTime() ?? 0;
  const cutoff = now - LONGEST_LIVE_MS;
  return new Date(now - ended > SAME_LIVE_MS ? Math.max(ended, cutoff) : cutoff);
}

/** One loud alert (phone and bell) per person per creator in this long. */
export const LOUD_ALERT_EVERY_MS = 6 * 60 * 60 * 1000;

/** Most phone alerts one person gets in 24 hours from people they do not follow. */
export const STRANGER_RINGS_PER_DAY = 3;

const easternHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });

/** 10 pm to 8 am US Eastern: only people who follow or said they are going are rung. */
export function lateAtNight(now = new Date()): boolean {
  const hour = Number(easternHour.format(now));
  return hour >= 22 || hour < 8;
}

/** More restarts than this in a row is not somebody's phone crashing. */
const MOST_RESTARTS = 10;

/**
 * Is this the creator's first live ever? A drop and reconnect of that live
 * still is, and so is starting again within the same half hour: after a crash
 * or a reload the Go live page makes a new show. Any other show that went on
 * air before means no, and so does this same room coming back after a real
 * break. Booked or abandoned shows never went on air, so they do not count.
 * Once people were told about this live as an ordinary one, it never turns
 * into a first.
 */
export async function isFirstLive(tx: Tx, creatorId: string, streamId: string, since: Date): Promise<boolean> {
  const stream = await tx.stream.findUnique({ where: { id: streamId }, select: { startedAt: true, endedAt: true } });
  if (stream?.endedAt && Date.now() - stream.endedAt.getTime() > SAME_LIVE_MS) return false;
  let next = stream?.startedAt ?? new Date();
  const earlier = await tx.stream.findMany({
    where: { creatorId, id: { not: streamId }, startedAt: { lte: next } },
    orderBy: { startedAt: 'desc' },
    take: MOST_RESTARTS + 1,
    select: { status: true, startedAt: true, endedAt: true },
  });
  if (earlier.length > MOST_RESTARTS) return false;
  for (const show of earlier) {
    const began = show.startedAt!;
    // Still on: its "ended" has not come in yet. An end from before it began
    // is from an earlier drop.
    const on = show.status === 'LIVE' && (!show.endedAt || show.endedAt < began);
    if (!on && (!show.endedAt || next.getTime() - show.endedAt.getTime() > SAME_LIVE_MS)) return false;
    if (Date.now() - began.getTime() > LONGEST_LIVE_MS) return false;
    next = began;
  }
  const toldNotFirst = await tx.notificationDelivery.findFirst({
    where: {
      notificationType: { in: [...LIVE_ALERT_TYPES] },
      sentAt: { gt: since },
      AND: [{ data: { path: ['creatorId'], equals: creatorId } }, { data: { path: ['first'], equals: false } }],
    },
    select: { id: true },
  });
  return !toldNotFirst;
}

/** How a live alert is recorded: a phone that rang, one being rung now, or only shown in the app. */
export const RANG = 'creator_live';
export const RINGING = 'creator_live_ringing';
export const IN_APP = 'creator_live_in_app';
export const LIVE_ALERT_TYPES = [RANG, RINGING, IN_APP] as const;

/** A ring still unanswered after this was cut off, by a restart say, and rang nobody. */
export const RINGING_FOR_MS = 10 * 60 * 1000;
export const didRing = (d: { notificationType: string; sentAt: Date }) =>
  d.notificationType === RANG || (d.notificationType === RINGING && Date.now() - d.sentAt.getTime() < RINGING_FOR_MS);

/** Held while deciding who may be rung by someone they do not follow. Taken after the creator's lock. */
export const strangerLock = (tx: Tx) => lockKey(tx, 'live-alert:strangers');

/**
 * Decide who still needs to hear about this live, and record it, in one step.
 * Mux can send the same go-live twice at once; the second waits here and then
 * finds everyone already told. Fans wait per creator (`queue`), because every
 * go-live is a new stream. Send nothing from inside `claim`.
 */
export function claimLiveAlert<T>(
  audience: 'fans' | 'owners',
  streamId: string,
  claim: (tx: Tx, since: Date) => Promise<T>,
  queue = streamId,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await lockKey(tx, `live-alert:${audience}:${queue}`);
      const stream = await tx.stream.findUnique({ where: { id: streamId }, select: { endedAt: true } });
      return claim(tx, thisLiveSince(stream?.endedAt));
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

interface Preferences {
  creatorLive: boolean;
  creatorReel: boolean;
  creatorStory: boolean;
  likes: boolean;
  comments: boolean;
  follows: boolean;
  gifts: boolean;
  mentions: boolean;
  streakReminder: boolean;
  comebackAlert: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

/** The person's own switches and quiet hours (UTC). No row means all on. */
export function preferencesAllow(
  prefs: Preferences | null | undefined,
  type: string,
  hour = new Date().getUTCHours(),
): boolean {
  if (!prefs) return true;
  const switches: Record<string, boolean> = {
    creator_live: prefs.creatorLive,
    creator_live_soon: prefs.creatorLive,
    creator_reel: prefs.creatorReel,
    creator_story: prefs.creatorStory,
    like: prefs.likes,
    comment: prefs.comments,
    follow: prefs.follows,
    gift: prefs.gifts,
    mention: prefs.mentions,
    streak_reminder: prefs.streakReminder,
    comeback_alert: prefs.comebackAlert,
  };
  if (switches[type] === false) return false;

  const { quietHoursStart: start, quietHoursEnd: end } = prefs;
  if (start == null || end == null) return true;
  // The second case wraps midnight (e.g. 22 to 7).
  const quiet = start <= end ? hour >= start && hour < end : hour >= start || hour < end;
  return !quiet;
}
