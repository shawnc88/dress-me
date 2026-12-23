import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { getBlockedUserIds } from '../utils/moderation';
import { ageStatuses } from './ageCheck';
import { getActiveFanSubGrant } from './fanGrants';
import { generatePlaybackToken, isSigningConfigured } from './streaming/mux';

type Viewer = { userId: string; role?: string } | undefined;

/**
 * 404 when the creator has blocked this viewer, or the viewer blocked them.
 * The owner and staff always get through; a signed-out visitor has no blocks.
 */
export async function assertNotBlocked(viewer: Viewer, creatorUserId: string): Promise<void> {
  if (!viewer || viewer.role === 'ADMIN' || viewer.userId === creatorUserId) return;
  if ((await getBlockedUserIds(viewer.userId)).has(creatorUserId)) {
    throw new AppError(404, 'Stream not found');
  }
}

/**
 * Who may watch: everyone for PUBLIC; members, the creator and staff otherwise.
 * The one rule for the room, its chat and people, the recording, and the live
 * preview in the drop-down. Blocks are assertNotBlocked's job: ask that first.
 */
export async function canWatchStream(
  stream: { streamType: string; creatorId: string; creator: { userId: string } },
  user: Viewer,
  db: Pick<typeof prisma, 'fanSubscription' | 'fanSubGrant'> = prisma,
): Promise<boolean> {
  if (stream.streamType === 'PUBLIC') return true;
  if (!user) return false;
  // Creators always get into their own room, and owners into every room.
  if (stream.creator.userId === user.userId || user.role === 'ADMIN') return true;

  const sub = await db.fanSubscription.findUnique({
    where: { userId_creatorId: { userId: user.userId, creatorId: stream.creatorId } },
  });
  if (sub?.status === 'ACTIVE') return true;
  // A gifted membership opens the same door (spec §4c read site 2).
  return !!(await getActiveFanSubGrant(user.userId, stream.creatorId, db));
}

/**
 * Recordings of somebody whose birth date says they are under 18 are for them
 * and for owners only. Worked out on every read and never stored, so a corrected
 * date or an eighteenth birthday brings them back. Everything below asks this
 * one rule. Nobody else is told why: to them there is no recording.
 *
 * Asks only about the creators in hand, so it costs the same however many
 * people under 18 there are.
 */
async function recordingsHiddenOf(viewer: Viewer, creatorUserIds: string[]): Promise<Set<string>> {
  if (viewer?.role === 'ADMIN') return new Set();
  const ids = [...new Set(creatorUserIds)].filter((id) => id !== viewer?.userId);
  if (ids.length === 0) return new Set();
  const ages = await ageStatuses(ids);
  return new Set(ids.filter((id) => ages.get(id) === 'under_18'));
}

export async function recordingHidden(viewer: Viewer, creatorUserId: string): Promise<boolean> {
  return (await recordingsHiddenOf(viewer, [creatorUserId])).has(creatorUserId);
}

const BATCH = 200;

/**
 * The recordings a list may show, in the order `read` gives them, at most
 * `most`. Hidden ones are passed over before they count, so a page is never
 * short. `read` needs an order without ties.
 */
export async function* shownRecordings<T extends { creator: { userId: string } }>(
  viewer: Viewer,
  most: number,
  read: (page: { skip: number; take: number }) => Promise<T[]>,
): AsyncGenerator<T> {
  let given = 0;
  for (let skip = 0; given < most; skip += BATCH) {
    const rows = await read({ skip, take: BATCH });
    const hidden = await recordingsHiddenOf(viewer, rows.map((r) => r.creator.userId));
    for (const row of rows) {
      if (hidden.has(row.creator.userId)) continue;
      yield row;
      if (++given >= most) return;
    }
    if (rows.length < BATCH) return;
  }
}

type RecordedShow = {
  status: string; replayUrl: string | null; muxPlaybackId: string | null; thumbnailUrl: string | null; creator: { userId: string };
};

/**
 * A show whose recording is hidden, as if it had never been recorded: ENDED,
 * because only a recording makes a show ARCHIVED. Unless it is on air, its live
 * playback id goes too: Mux may still play the old show from it.
 */
function withoutRecording<T extends RecordedShow>(show: T): T {
  const over = show.status === 'ENDED' || show.status === 'ARCHIVED';
  return {
    ...show,
    status: over ? 'ENDED' : show.status,
    replayUrl: null,
    muxPlaybackId: over || (show.replayUrl && show.status !== 'LIVE') ? null : show.muxPlaybackId,
    thumbnailUrl: /mux\.com/.test(show.thumbnailUrl ?? '') ? null : show.thumbnailUrl,
  };
}

/** Shows as this viewer may see them. One on air or booked can have a recording already: it stays, without it. */
export async function showsShownTo<T extends RecordedShow>(viewer: Viewer, shows: T[]): Promise<T[]> {
  const hidden = await recordingsHiddenOf(viewer, shows.map((s) => s.creator.userId));
  return shows.map((s) => (hidden.has(s.creator.userId) ? withoutRecording(s) : s));
}

/** The status alone, for the answers that carry nothing else of the recording. */
export async function statusShownTo(viewer: Viewer, show: { status: string; creator: { userId: string } }): Promise<string> {
  return show.status === 'ARCHIVED' && (await recordingHidden(viewer, show.creator.userId)) ? 'ENDED' : show.status;
}

/** Everyone the members' door opens for: the same two ways in as above. */
export async function memberUserIds(creatorId: string): Promise<string[]> {
  const [subs, grants] = await Promise.all([
    prisma.fanSubscription.findMany({ where: { creatorId, status: 'ACTIVE' }, select: { userId: true } }),
    prisma.fanSubGrant.findMany({
      where: { creatorId, status: 'ACTIVE', currentPeriodEnd: { gt: new Date() } },
      select: { recipientUserId: true },
    }),
  ]);
  return [...new Set([...subs.map((s) => s.userId), ...grants.map((g) => g.recipientUserId)])];
}

export interface Playback {
  playbackUrl: string | null;
  tokens: { video?: string; thumbnail?: string; storyboard?: string } | null;
}

/** Playback for someone canWatchStream() said yes to. */
export function playbackFor(muxPlaybackId: string | null): Playback {
  if (!muxPlaybackId) return { playbackUrl: null, tokens: null };
  return {
    playbackUrl: `https://stream.mux.com/${muxPlaybackId}.m3u8`,
    tokens: isSigningConfigured()
      ? {
          video: generatePlaybackToken(muxPlaybackId, 'video') || undefined,
          thumbnail: generatePlaybackToken(muxPlaybackId, 'thumbnail') || undefined,
          storyboard: generatePlaybackToken(muxPlaybackId, 'storyboard') || undefined,
        }
      : null,
  };
}
