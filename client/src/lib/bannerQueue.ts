// The rules behind the drop-down banner, kept free of React and the DOM so they
// can be tested: what counts as a live alert, what shows next, and for how long.

export interface Notif {
  id: string;
  userId?: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, any> | null;
  createdAt: string;
}

export interface LiveCard {
  streamId: string;
  name: string;
  title: string;
  avatarUrl: string | null;
  /** Channel, and how the reader knows them. */
  channel: string;
  /** Their first live ever, for someone who does not follow them. */
  first: boolean;
  /** Set when the reader does not follow them: the card offers to. */
  followId: string | null;
}

/** The live card for a notification, or null when it is an ordinary one. */
export function liveCardOf(n: Notif): LiveCard | null {
  const d = n.data;
  if (n.type !== 'stream_live' && n.type !== 'owner_live') return null;
  // A "starts in 15 minutes" reminder shares the type but nobody is live yet.
  if (d?.kind !== 'live' || typeof d.streamId !== 'string') return null;
  const handle = d.creatorUsername ? `@${d.creatorUsername}` : '';
  const name = d.creatorName || handle || 'Someone';
  const channel = d.follows
    ? `You follow ${handle || 'them'}`
    : d.going
      ? `You said you'd be there${handle ? ` · ${handle}` : ''}`
      : handle;
  // Owners get their own kind of card, and an old server may not say.
  const followId = n.type === 'stream_live' && d.follows === false && typeof d.creatorId === 'string' ? d.creatorId : null;
  const avatarUrl =
    typeof d.creatorAvatarUrl === 'string' && !d.creatorAvatarUrl.startsWith('data:') ? d.creatorAvatarUrl : null;
  return { streamId: d.streamId, name, title: d.streamTitle || '', avatarUrl, channel, first: d.firstLive === true, followId };
}

/** Said on the window when the card's Follow has saved, so the screen behind it shows it too. */
export const FOLLOWED_EVENT = 'bwm:followed';

/** What a screen reader says for a live card. */
export function spokenLive(card: LiveCard): string {
  return card.first
    ? `New on Be With Me: ${card.name} is live for the first time. Come say hi.`
    : [`${card.name} is live now`, card.title].filter(Boolean).join('. ');
}

/** True where a live card would be in the way: that show's own pages, or the broadcast screen. */
export function hidesLiveCard(path: string, streamId: string): boolean {
  const p = path.split(/[?#]/)[0];
  return p === '/dashboard/go-live' || ['stream', 'suite', 'class'].some((page) => p === `/${page}/${streamId}`);
}

const ORDINARY_MAX_WAIT_MS = 60_000;
const LIVE_MAX_AGE_MS = 60 * 60_000;
// Two alerts for a room this close are one live. The server sends a second one
// only when the room comes back after a real break.
const SAME_LIVE_MS = 30 * 60_000;

export class BannerQueue {
  private waiting: { n: Notif; at: number; live: boolean }[] = [];
  private seen = new Set<string>();
  private rooms = new Map<string, number>(); // room → when its last alert was made

  /** Known already (the backlog at app start): never show it. */
  markSeen(n: Notif) {
    this.seen.add(n.id);
    const live = liveCardOf(n);
    if (live) this.rooms.set(live.streamId, Math.max(Date.parse(n.createdAt), this.rooms.get(live.streamId) ?? 0));
  }

  /** False when this notification, or this live, was already taken. */
  isNew(n: Notif): boolean {
    if (this.seen.has(n.id)) return false;
    const live = liveCardOf(n);
    const last = live && this.rooms.get(live.streamId);
    return !last || Date.parse(n.createdAt) - last > SAME_LIVE_MS;
  }

  add(n: Notif, now = Date.now()) {
    this.markSeen(n);
    this.insert({ n, at: now, live: !!liveCardOf(n) });
  }

  /** Taken out but not shown (the app went off screen): first in line again. */
  putBack(n: Notif, now = Date.now()) {
    this.waiting.unshift({ n, at: now, live: !!liveCardOf(n) });
  }

  /** Live first, then oldest first. Skips anything that waited too long to matter. */
  next(now = Date.now()): Notif | null {
    for (let entry = this.waiting.shift(); entry; entry = this.waiting.shift()) {
      const stale = entry.live
        ? now - Date.parse(entry.n.createdAt) > LIVE_MAX_AGE_MS
        : now - entry.at > ORDINARY_MAX_WAIT_MS;
      if (!stale) return entry.n;
    }
    return null;
  }

  clear() {
    this.waiting = [];
    this.seen.clear();
    this.rooms.clear();
  }

  private insert(entry: { n: Notif; at: number; live: boolean }) {
    const firstOrdinary = entry.live ? this.waiting.findIndex((e) => !e.live) : -1;
    if (firstOrdinary < 0) this.waiting.push(entry);
    else this.waiting.splice(firstOrdinary, 0, entry);
  }
}

/** Where the picture in a live card is. `playing` carries when it first showed. */
export type VideoState = { is: 'none' } | { is: 'waiting' } | { is: 'playing'; since: number };

/**
 * When a card goes back up, in ms after it came down (time under a finger is
 * not counted by the caller). A new broadcast can take a few seconds to have
 * a first frame, so a waiting card stays a little longer than a photo card.
 */
export function hideAfter(card: { live: boolean; video: VideoState; liveWaiting?: boolean }): number {
  if (!card.live) return card.liveWaiting ? 1500 : 5000;
  if (card.video.is === 'playing') return Math.min(card.video.since + 6000, 11_000);
  return card.video.is === 'waiting' ? 7000 : 6000;
}

/** The account a login token belongs to. */
export function userIdOf(token: string | null): string | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part)).userId || null;
  } catch {
    return null;
  }
}
