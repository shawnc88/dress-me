import { prisma } from '../utils/prisma';
import { getActiveFanSubGrant } from './fanGrants';
import { generatePlaybackToken, isSigningConfigured } from './streaming/mux';

const MEMBERS_ONLY = ['PREMIUM', 'ELITE', 'PRIVATE'];

/**
 * Who may watch a room. The one rule for every place that hands out playback:
 * the room itself and the live preview in the drop-down.
 */
export async function canWatchStream(
  stream: { streamType: string; creatorId: string; creator: { userId: string } },
  user: { userId: string; role: string } | undefined,
): Promise<boolean> {
  if (!MEMBERS_ONLY.includes(stream.streamType)) return true;
  if (!user) return false;
  // Creators always get into their own room, and owners into every room.
  if (stream.creator.userId === user.userId || user.role === 'ADMIN') return true;

  const sub = await prisma.fanSubscription.findUnique({
    where: { userId_creatorId: { userId: user.userId, creatorId: stream.creatorId } },
  });
  if (sub?.status === 'ACTIVE') return true;
  // A gifted membership opens the same door (spec §4c read site 2).
  return !!(await getActiveFanSubGrant(user.userId, stream.creatorId));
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
