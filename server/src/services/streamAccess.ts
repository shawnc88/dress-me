import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { getBlockedUserIds } from '../utils/moderation';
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
