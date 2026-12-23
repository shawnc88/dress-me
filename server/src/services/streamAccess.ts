import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { getBlockedUserIds } from '../utils/moderation';
import { ageStatus, under18UserIds } from './ageCheck';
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
 * date or an eighteenth birthday brings them back. Two ways to ask the one rule:
 * for a single show, and for a list. Nobody else is told why: to them there is
 * no recording.
 */
export async function recordingHidden(viewer: Viewer, creatorUserId: string): Promise<boolean> {
  if (viewer?.role === 'ADMIN' || viewer?.userId === creatorUserId) return false;
  return (await ageStatus(creatorUserId)) === 'under_18';
}

/** The same rule for a query. Put it under AND, so it can't replace another `creator` filter. */
export async function recordingsShownTo(viewer: Viewer): Promise<Prisma.StreamWhereInput> {
  if (viewer?.role === 'ADMIN') return {};
  const hidden = (await under18UserIds()).filter((id) => id !== viewer?.userId);
  return hidden.length ? { creator: { userId: { notIn: hidden } } } : {};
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
