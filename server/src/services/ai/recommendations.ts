import { prisma } from '../../utils/prisma';
import { getBlockedCreatorIds } from '../../utils/moderation';
import { under18UserIds } from '../ageCheck';
import { publicCreatorSelect, publicStream } from '../../routes/streams';

export async function getRecommendedStreams(userId: string, limit = 10) {
  // Open shows only: a members-only one is found on its creator's page. Raw
  // rows carry stream keys and payout details, so they go through publicStream.
  const open = {
    streamType: 'PUBLIC' as const,
    creatorId: { notIn: [...(await getBlockedCreatorIds(userId))] },
    creator: { userId: { notIn: await under18UserIds() }, user: { hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } } },
  };

  // Fetch live streams first (highest priority), then scheduled, then recent archived
  const [liveStreams, scheduledStreams, recentArchived] = await Promise.all([
    prisma.stream.findMany({
      where: { status: 'LIVE', ...open },
      include: {
        creator: {
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        },
      },
      orderBy: { viewerCount: 'desc' },
      take: limit,
    }),
    prisma.stream.findMany({
      where: {
        status: 'SCHEDULED',
        ...open,
        scheduledFor: { gte: new Date() },
      },
      include: {
        creator: {
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        },
      },
      orderBy: { scheduledFor: 'asc' },
      take: 5,
    }),
    prisma.stream.findMany({
      where: {
        status: 'ARCHIVED',
        ...open,
        replayUrl: { not: null },
      },
      include: {
        creator: {
          include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
        },
      },
      orderBy: { peakViewers: 'desc' },
      take: 5,
    }),
  ]);

  // Combine and deduplicate, prioritizing live > scheduled > archived
  const seen = new Set<string>();
  const result = [];

  for (const stream of [...liveStreams, ...scheduledStreams, ...recentArchived]) {
    if (!seen.has(stream.id) && result.length < limit) {
      seen.add(stream.id);
      result.push(stream);
    }
  }

  return result.map(publicStream);
}

export async function getTrendingCreators(limit = 10, viewerId?: string) {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const creators = await prisma.creatorProfile.findMany({
    // Public "top creators" list: hidden accounts never appear, and a creator
    // tile needs a real portrait (a letter avatar reads as a bot).
    where: {
      id: { notIn: [...(await getBlockedCreatorIds(viewerId))] },
      userId: { notIn: await under18UserIds() },
      user: { hiddenFromPublic: false, avatarUrl: { not: null }, username: { not: { startsWith: 'deleted_' } } },
    },
    select: {
      ...publicCreatorSelect,
      totalEarnings: true, // for the score only, dropped below
      streams: {
        where: { createdAt: { gte: thirtyDaysAgo } },
        select: { peakViewers: true, viewerCount: true },
      },
      _count: { select: { streams: true } },
    },
  });

  // Score creators: recent stream count * 3 + total peak viewers + gift revenue proxy
  const scored = creators.map((c) => {
    const recentStreamCount = c.streams.length;
    const totalPeakViewers = c.streams.reduce((sum, s) => sum + s.peakViewers, 0);
    const score = recentStreamCount * 3 + totalPeakViewers + c.totalEarnings / 100;

    return { ...c, score };
  });

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map(({ score, streams, _count, totalEarnings, ...rest }) => ({
    ...rest,
    recentStreams: streams.length,
    totalStreams: _count.streams,
  }));
}
