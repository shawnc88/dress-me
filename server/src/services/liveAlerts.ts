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
const SAME_LIVE_MS = 30 * 60 * 1000;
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

/**
 * Is this the creator's first live ever? A drop and reconnect of that live
 * still is. An earlier show that went on air means no, and so does this same
 * room coming back after a real break. Booked or abandoned shows never went on
 * air, so they do not count. Once people were told about this live (since it
 * began) as an ordinary one, it never turns into a first.
 */
export async function isFirstLive(tx: Tx, creatorId: string, streamId: string, since: Date): Promise<boolean> {
  const stream = await tx.stream.findUnique({ where: { id: streamId }, select: { startedAt: true, endedAt: true } });
  if (stream?.endedAt && Date.now() - stream.endedAt.getTime() > SAME_LIVE_MS) return false;
  const startedAt = stream?.startedAt ?? new Date();
  const earlier = await tx.stream.findFirst({
    where: {
      creatorId,
      id: { not: streamId },
      // Two at the very same instant: one of them is first, not both.
      OR: [{ startedAt: { lt: startedAt } }, { startedAt, id: { lt: streamId } }],
    },
    select: { id: true },
  });
  if (earlier) return false;
  const toldNotFirst = await tx.notificationDelivery.findFirst({
    where: {
      notificationType: { in: [...LIVE_ALERT_TYPES] },
      sentAt: { gt: since },
      AND: [{ data: { path: ['streamId'], equals: streamId } }, { data: { path: ['first'], equals: false } }],
    },
    select: { id: true },
  });
  return !toldNotFirst;
}

/** How a live alert is recorded: a phone that rang, or only shown in the app. */
export const RANG = 'creator_live';
export const IN_APP = 'creator_live_in_app';
export const LIVE_ALERT_TYPES = [RANG, IN_APP] as const;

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
