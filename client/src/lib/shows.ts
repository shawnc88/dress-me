import { ApiError, apiFetch } from '@/utils/api';

/**
 * Shows: live now, booked, and the ones that just ended. The one place that
 * asks the server for them, so the sign-in token always goes along (without it
 * the server cannot leave out people the viewer has blocked).
 */

export interface ShowCreator {
  creatorId: string;
  /** User id. Compare with the signed-in user for "own show". */
  userId?: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

/** Hearts and gifts so far; `liked` is the viewer's own. */
export interface Hearts { likes: number; liked: boolean; gifts: number }

export interface Show {
  id: string;
  title: string;
  status: 'SCHEDULED' | 'LIVE' | 'ENDED' | 'ARCHIVED';
  scheduledFor: string | null;
  startedAt: string | null;
  /** True for a standing show ("Jpa, every week"). */
  weekly: boolean;
  /** Only ever the picture the creator chose. Null = draw plain, never stock. */
  thumbnailUrl: string | null;
  playbackId: string | null;
  creator: ShowCreator;
  hearts?: Hearts;
}

/** A finished show anyone may watch again. Always label it wasLiveLabel(). */
export interface WasLive {
  id: string;
  title: string;
  endedAt: string;
  seconds: number;
  playbackId: string | null;
  thumbnailUrl: string | null;
  creator: ShowCreator;
  likes?: number;
  liked?: boolean;
  gifts?: number;
}

/** Maps a raw /api/streams row (also what /api/streams/:id returns as `stream`). */
export function toShow(s: any): Show {
  const user = s.creator?.user ?? {};
  return {
    id: s.id,
    title: s.title || '',
    status: s.status,
    scheduledFor: s.scheduledFor ?? null,
    startedAt: s.startedAt ?? null,
    weekly: s.recurrenceRule === 'weekly',
    thumbnailUrl: s.thumbnailUrl || null,
    playbackId: s.muxPlaybackId ?? null,
    hearts: { likes: s.likes ?? 0, liked: !!s.liked, gifts: s.gifts ?? 0 },
    creator: {
      creatorId: s.creatorId ?? s.creator?.id,
      userId: s.creator?.userId,
      username: user.username || '',
      displayName: user.displayName || user.username || '',
      avatarUrl: user.avatarUrl ?? null,
    },
  };
}

/** Live shows (fullest first) and booked shows (soonest first). Throws if either read fails. */
export async function fetchShows(): Promise<{ live: Show[]; upcoming: Show[] }> {
  const [live, upcoming] = await Promise.all([
    apiFetch<{ streams: any[] }>('/api/streams?status=LIVE&limit=20'),
    apiFetch<{ streams: any[] }>('/api/streams?status=SCHEDULED&limit=20'),
  ]);
  return { live: (live.streams ?? []).map(toShow), upcoming: (upcoming.streams ?? []).map(toShow) };
}

/** Recordings from the last two weeks, newest first, at most 2 per creator. */
export async function fetchWasLive(limit = 20): Promise<WasLive[]> {
  const data = await apiFetch<{ replays: WasLive[] }>(`/api/replays/recent?limit=${limit}`);
  return data.replays ?? [];
}

/** True only when the server says this recording can't be watched any more, never when it can't be reached. */
export async function recordingGone(id: string): Promise<boolean> {
  try {
    return !(await apiFetch<{ stream: any }>(`/api/streams/${id}`)).stream?.replayUrl;
  } catch (e) {
    return e instanceof ApiError && e.statusCode === 404;
  }
}

/** House and review accounts: shown below real people, never hidden. */
export function isHouseAccount(username: string | null | undefined): boolean {
  return !!username && (username.startsWith('bwm.') || ['bewithme', 'ava_live', 'appreviewer'].includes(username));
}

const MIN = 60_000;

export type ShowState = 'live' | 'upcoming' | 'soon' | 'starting' | 'missed' | 'ended';

/**
 * upcoming: over 60 min away. soon: 60 to 0. starting: up to 15 min late.
 * missed: later than that, or no time set. A missed show loses the top spot.
 */
export function showState(show: Pick<Show, 'status' | 'scheduledFor'>, now = Date.now()): ShowState {
  if (show.status === 'LIVE') return 'live';
  if (show.status !== 'SCHEDULED') return 'ended';
  if (!show.scheduledFor) return 'missed';
  const left = new Date(show.scheduledFor).getTime() - now;
  if (left > 60 * MIN) return 'upcoming';
  if (left > 0) return 'soon';
  return left > -15 * MIN ? 'starting' : 'missed';
}

/** Whole days between two moments on the viewer's own calendar. */
function daysBetween(from: Date, to: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/** First word of a name: "Shawn Cody" -> "Shawn". */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

export interface ShowTime {
  /** "10" and "26", to draw either side of the square colon. */
  hour: string;
  minute: string;
  /** "PM", or null where people use a 24-hour clock. */
  period: string | null;
  /** "10:26 PM" */
  time: string;
  /** "Monday, Dec 28" */
  day: string;
  /** "Mon" and "Dec 28", where there is room for little else */
  weekday: string;
  short: string;
  /** "today", "tomorrow", "in 6 days" ("yesterday" and older read "Dec 18") */
  distance: string;
  /** "Monday December 28", for spoken labels */
  spokenDay: string;
}

/** A start time in the viewer's own time zone and clock. */
export function formatShow(iso: string, now = new Date(), locale?: string): ShowTime {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).formatToParts(d);
  const part = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = part('hour');
  const minute = part('minute');
  const period = part('dayPeriod').toUpperCase().replace(/[.\s]/g, '') || null;
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, o).format(d);
  const days = daysBetween(now, d);
  return {
    hour,
    minute,
    period,
    time: `${hour}:${minute}${period ? ` ${period}` : ''}`,
    day: `${f({ weekday: 'long' })}, ${f({ month: 'short', day: 'numeric' })}`,
    weekday: f({ weekday: 'short' }),
    short: f({ month: 'short', day: 'numeric' }),
    distance: days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 1 ? `in ${days} days` : f({ month: 'short', day: 'numeric' }),
    spokenDay: `${f({ weekday: 'long' })} ${f({ month: 'long', day: 'numeric' })}`,
  };
}

/** "Was live Dec 18": how every recording is labelled. */
export function wasLiveLabel(iso: string): string {
  return `Was live ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso))}`;
}

export function showUrl(id: string): string {
  return `https://bewithme.live/class/${id}`;
}

/** Opens the share sheet, or copies the link where there is none. */
export async function shareShow(show: Pick<Show, 'id' | 'title' | 'creator'>): Promise<'shared' | 'copied' | 'cancelled' | 'failed'> {
  const url = showUrl(show.id);
  const text = `${show.creator.displayName} on Be With Me${show.title ? `: ${show.title}` : ''}`;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'Be With Me', text, url });
      return 'shared';
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return 'cancelled';
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/** Saves a one-hour calendar entry with a reminder 15 minutes before. */
export function downloadIcs(title: string, host: string, startIso: string, url: string) {
  const dt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, ' ');
  const start = new Date(startIso);
  const end = new Date(start.getTime() + 60 * MIN);
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BeWithMe Live//EN', 'BEGIN:VEVENT',
    `UID:${Date.now()}@bewithme.live`, `DTSTAMP:${dt(new Date())}`,
    `DTSTART:${dt(start)}`, `DTEND:${dt(end)}`,
    `SUMMARY:${esc(`${title}, live with ${host}`)}`,
    `DESCRIPTION:${esc(`Join live: ${url}`)}`, `URL:${url}`,
    'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', `DESCRIPTION:${esc(title)} starts soon`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = 'bewithme-event.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
