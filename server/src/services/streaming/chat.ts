import { Server as SocketServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { AuthPayload } from '../../middleware/auth';
import { moderateContent } from '../ai/moderation';
import { getViewerFlair } from '../viewerFlair';
import { getActiveFanSubGrant } from '../fanGrants';
import { getBlockedUserIds } from '../../utils/moderation';
import { assertNotBlocked, canWatchStream } from '../../routes/streams';

interface ChatUser {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: string;
}

// Rate limit: max messages per user per window
const RATE_LIMIT_WINDOW_MS = 10_000; // 10 seconds
const RATE_LIMIT_MAX = 5; // 5 messages per 10 seconds
const MAX_RATE_LIMIT_ENTRIES = 50_000; // cap map size
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(userId: string): boolean {
  const now = Date.now();
  const entry = rateLimitMap.get(userId);

  if (!entry || now > entry.resetAt) {
    // Cap map size to prevent unbounded growth
    if (rateLimitMap.size >= MAX_RATE_LIMIT_ENTRIES) {
      // Evict oldest entries
      const iter = rateLimitMap.entries();
      for (let i = 0; i < 1000; i++) {
        const next = iter.next();
        if (next.done) break;
        rateLimitMap.delete(next.value[0]);
      }
    }
    rateLimitMap.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }

  if (entry.count >= RATE_LIMIT_MAX) return true;
  entry.count++;
  return false;
}

// Clean up stale rate limit entries every 60s
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateLimitMap) {
    if (now > entry.resetAt) rateLimitMap.delete(key);
  }
}, 60_000);

// Cache subscription badges per user for 60s to avoid DB spam
const badgeCache = new Map<string, { badge: string | null; expiresAt: number }>();

export async function getSubscriptionBadge(userId: string, streamCreatorId?: string): Promise<string | null> {
  const cacheKey = `${userId}:${streamCreatorId || 'any'}`;
  const cached = badgeCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.badge;

  let badge: string | null = null;

  try {
    if (streamCreatorId) {
      const sub = await prisma.fanSubscription.findFirst({
        where: { userId, creatorId: streamCreatorId, status: 'ACTIVE' },
        include: { tier: { select: { name: true } } },
      });

      if (sub) {
        switch (sub.tier.name) {
          case 'INNER_CIRCLE': badge = 'INNER_CIRCLE'; break;
          case 'VIP': badge = 'VIP'; break;
          case 'SUPPORTER': badge = 'SUPPORTER'; break;
        }
      }

      // A sponsored seat is a FanSubGrant, not a FanSubscription — it earns
      // the same badge (spec §4c: three entitlement read sites, this is one).
      if (!badge) {
        const grant = await getActiveFanSubGrant(userId, streamCreatorId);
        if (grant) badge = grant.tierName;
      }
    }
  } catch {}

  badgeCache.set(cacheKey, { badge, expiresAt: Date.now() + 60_000 });
  return badge;
}

/** The room, if this person may be in it: not blocked either way, and a member where it is members-only. */
async function openRoom(user: ChatUser, streamId: string): Promise<{ creatorId: string } | null> {
  try {
    const stream = await prisma.stream.findUnique({
      where: { id: streamId },
      select: { streamType: true, creatorId: true, creator: { select: { userId: true } } },
    });
    if (!stream) return null;
    await assertNotBlocked(user, stream.creator.userId);
    return (await canWatchStream(user, stream)) ? stream : null;
  } catch {
    return null;
  }
}

/**
 * A stored gift line reads "Nina sent crown x3 (1500 threads): for you". The
 * live event carries those parts separately, so history does too.
 */
export function readGiftLine(content: string, displayName: string) {
  const rest = content.startsWith(`${displayName} `) ? content.slice(displayName.length) : content;
  const m = /\bsent (\S+?)(?: x(\d+))? \((\d+) threads\)(?:: ([\s\S]*))?$/.exec(rest);
  if (!m) return {};
  return { giftType: m[1], quantity: Number(m[2] ?? 1), threads: Number(m[3]), content: m[4] ?? '' };
}

export function setupChatSocket(io: SocketServer) {
  // Auth middleware for socket connections
  io.use(async (socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error('Authentication required'));

    try {
      const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as AuthPayload;
      const user = await prisma.user.findUnique({
        where: { id: payload.userId },
        select: { id: true, username: true, displayName: true, avatarUrl: true, role: true },
      });
      if (!user) return next(new Error('User not found'));

      (socket as any).user = {
        userId: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        role: user.role,
      } satisfies ChatUser;

      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = (socket as any).user as ChatUser;
    // Track which streams this socket has joined (for cleanup on disconnect)
    const joinedStreams = new Set<string>();

    // Every authenticated socket joins its own room. Server-side events aimed
    // at ONE person (the Plus monthly drop, an off-live gift landing on a
    // creator who isn't in any stream room) emit to `user:${id}`.
    socket.join(`user:${user.userId}`);

    logger.debug(`Chat connected: ${user.username}`);

    // Join a stream's chat room. The people in it come and go by
    // /api/engagement (join, ping, leave): that is what counts viewers and
    // announces arrivals, so this only opens the chat.
    socket.on('join-stream', async (streamId: string) => {
      if (typeof streamId !== 'string' || joinedStreams.has(streamId)) return;
      joinedStreams.add(streamId); // before the wait, so a double tap joins once
      const stream = await openRoom(user, streamId);
      if (!stream) { joinedStreams.delete(streamId); return; }
      if (!joinedStreams.has(streamId) || !socket.connected) return; // left meanwhile
      socket.join(`stream:${streamId}`);
    });

    // Send chat message
    socket.on('chat-message', async (data: { streamId: string; content: string }) => {
      if (!data.content?.trim()) return;

      // Rate limit check
      if (isRateLimited(user.userId)) {
        socket.emit('message-blocked', {
          reason: 'You sent a lot at once. Wait a few seconds.',
        });
        return;
      }

      const stream = await openRoom(user, data.streamId);
      if (!stream) {
        socket.emit('message-blocked', { reason: 'This room is not open to you.' });
        return;
      }

      const moderation = moderateContent(data.content.trim().slice(0, 500));

      if (!moderation.allowed) {
        socket.emit('message-blocked', {
          reason: 'It goes against the chat rules.',
        });
        return;
      }

      const message = await prisma.chatMessage.create({
        data: {
          streamId: data.streamId,
          userId: user.userId,
          content: moderation.sanitized,
        },
      });

      // Get subscription badge + flair (fan club, wealth level)
      const [badge, flair] = await Promise.all([
        getSubscriptionBadge(user.userId, stream.creatorId),
        getViewerFlair(user.userId, stream.creatorId),
      ]);

      // Two people who blocked each other never see each other's messages.
      const blocked = await getBlockedUserIds(user.userId);
      io.to(`stream:${data.streamId}`).except([...blocked].map((id) => `user:${id}`)).emit('new-message', {
        id: message.id,
        type: 'text',
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        role: user.role,
        badge,
        club: flair.club,
        level: flair.level,
        plus: flair.plus,
        content: moderation.sanitized,
        timestamp: message.createdAt,
      });
    });

    // Gift notifications are now emitted directly from POST /api/threads/gift
    // after the DB transaction succeeds. No client-side gift-sent event needed.
    // This prevents gift spoofing — only paid gifts appear in chat.

    // Chat history sync — send recent messages on reconnect
    socket.on('chat-sync', async (streamId: string) => {
      if (!streamId) return;
      try {
        const room = await openRoom(user, streamId);
        if (!room) return;
        const blocked = await getBlockedUserIds(user.userId);
        const recentMessages = await prisma.chatMessage.findMany({
          where: {
            streamId,
            isDeleted: false,
            userId: { notIn: [...blocked] },
            // Hidden accounts are never listed in a room. Their own lines and
            // the host's stay.
            user: { OR: [{ hiddenFromPublic: false }, { id: user.userId }, { creatorProfile: { id: room.creatorId } }] },
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            user: { select: { username: true, displayName: true, avatarUrl: true, role: true } },
          },
        });

        const formatted = recentMessages.reverse().map(msg => ({
          id: msg.id,
          type: msg.type === 'GIFT' ? 'gift' : 'text',
          username: msg.user.username,
          displayName: msg.user.displayName,
          avatarUrl: msg.user.avatarUrl,
          role: msg.user.role,
          content: msg.content,
          ...(msg.type === 'GIFT' ? readGiftLine(msg.content, msg.user.displayName) : {}),
          timestamp: msg.createdAt,
        }));

        socket.emit('chat-history', formatted);
      } catch (err) {
        logger.error('Chat sync error:', err);
      }
    });

    // Poll vote
    socket.on('poll-vote', async (data: { streamId: string; pollId: string; optionId: string }) => {
      io.to(`stream:${data.streamId}`).emit('poll-updated', {
        pollId: data.pollId,
        optionId: data.optionId,
        voter: user.displayName,
      });
    });

    // Leave stream (explicit)
    socket.on('leave-stream', async (streamId: string) => {
      if (!joinedStreams.has(streamId)) return;
      socket.leave(`stream:${streamId}`);
      joinedStreams.delete(streamId);
    });

    // Disconnect — clean up ALL joined streams
    socket.on('disconnect', async () => {
      logger.debug(`Chat disconnected: ${user.username} (was in ${joinedStreams.size} streams)`);
      joinedStreams.clear();
    });
  });
}
