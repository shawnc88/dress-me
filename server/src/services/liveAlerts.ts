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
