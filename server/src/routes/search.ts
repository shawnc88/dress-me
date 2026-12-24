import { under18UserIds } from '../services/ageCheck';
import { showsShownTo } from '../services/streamAccess';
import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../utils/prisma';
import { optionalAuth } from '../middleware/auth';
import { getBlockedCreatorIds, getBlockedUserIds, getHiddenCreatorIds } from '../utils/moderation';

export const searchRouter = Router();

/** Who this viewer must not be shown: blocked either way, and creators kept out of public lists. */
async function leftOut(userId: string | undefined) {
  const [users, blocked, hidden] = await Promise.all([getBlockedUserIds(userId), getBlockedCreatorIds(userId), getHiddenCreatorIds()]);
  return { userIds: [...users], creatorIds: [...new Set([...blocked, ...hidden])] };
}

type BaseUser = { id: string; username: string; displayName: string; avatarUrl: string | null; role?: string };

/** Adds what a "find a creator" row needs: what they do, how many follow, live or not. */
async function withCreatorFacts(users: BaseUser[]) {
  if (users.length === 0) return [];
  const profiles = await prisma.creatorProfile.findMany({
    where: { userId: { in: users.map((u) => u.id) } },
    select: { id: true, userId: true, category: true },
  });
  const ids = profiles.map((p) => p.id);
  const [counts, live] = await Promise.all([
    ids.length
      ? prisma.userFollow.groupBy({ by: ['creatorId'], where: { creatorId: { in: ids } }, _count: { _all: true } })
      : [],
    ids.length
      ? prisma.stream.findMany({ where: { status: 'LIVE', creatorId: { in: ids } }, select: { id: true, creatorId: true } })
      : [],
  ]);
  const byUser = new Map(profiles.map((p) => [p.userId, p]));
  const countMap = new Map(counts.map((c) => [c.creatorId, c._count._all]));
  const liveMap = new Map(live.map((l) => [l.creatorId, l.id]));
  return users.map((u) => {
    const p = byUser.get(u.id);
    return {
      ...u,
      creatorId: p?.id ?? null,
      category: p?.category ?? null,
      followerCount: p ? countMap.get(p.id) ?? 0 : 0,
      liveStreamId: p ? liveMap.get(p.id) ?? null : null,
    };
  });
}

// GET /api/search?q=... — Search users, reels, hashtags
searchRouter.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = (req.query.q as string || '').trim();
    const out = await leftOut(req.user?.userId);
    if (!q) {
      // Return trending data when no query
      const trendingReels = await prisma.reel.findMany({
        take: 12,
        orderBy: { viewsCount: 'desc' },
        where: { createdAt: { gt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }, creatorId: { notIn: out.creatorIds } },
      });

      // This shelf suggests people. Somebody typing a name is not suggesting: that finds everyone.
      const under18 = await under18UserIds();
      const topCreators = await prisma.creatorProfile.findMany({
        take: 40,
        // Anonymized deleted accounts keep their creator profile row — never
        // surface them as creators. Hidden accounts are excluded, and a
        // creator shelf tile needs a real portrait (letter avatars read as bots).
        where: {
          userId: { notIn: [...out.userIds, ...under18] },
          user: {
            // House channels (bwm.*) are not people to follow; staff accounts neither.
            NOT: [{ username: { startsWith: 'deleted_' } }, { username: { startsWith: 'bwm.' } }],
            role: 'CREATOR',
            hiddenFromPublic: false,
            avatarUrl: { not: null },
          },
        },
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true, role: true } } },
      });
      // Live first, then most followed. Earnings are not a ranking a viewer cares about.
      const topUsers = (await withCreatorFacts(topCreators.map((c) => c.user)))
        .sort((x, y) => Number(!!y.liveStreamId) - Number(!!x.liveStreamId) || y.followerCount - x.followerCount)
        .slice(0, 12);

      // Get trending hashtags from recent reels
      const recentReels = await prisma.reel.findMany({
        take: 200,
        where: { creatorId: { notIn: out.creatorIds } },
        orderBy: { createdAt: 'desc' },
        select: { hashtags: true },
      });
      const tagCounts = new Map<string, number>();
      for (const r of recentReels) {
        for (const tag of r.hashtags) {
          tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
        }
      }
      const trendingTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([tag, count]) => ({ tag, count }));

      return res.json({
        users: topUsers,
        reels: trendingReels,
        tags: trendingTags,
      });
    }

    const searchTerm = `%${q}%`;
    const isHashtag = q.startsWith('#');
    const cleanTag = q.replace(/^#/, '').toLowerCase();

    // Search users
    const users = await prisma.user.findMany({
      where: {
        id: { notIn: out.userIds },
        username: { not: { startsWith: 'deleted_' } },
        hiddenFromPublic: false,
        role: { not: 'ADMIN' },
        OR: [
          { username: { contains: q, mode: 'insensitive' } },
          { displayName: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: { id: true, username: true, displayName: true, avatarUrl: true, role: true },
      take: 10,
    });

    // Search reels by caption or hashtags, plus the videos of any creator the
    // search matched: looking up a person should fill the grid with their work.
    const matchedProfiles = isHashtag || users.length === 0
      ? []
      : await prisma.creatorProfile.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { id: true } });
    const reels = await prisma.reel.findMany({
      where: isHashtag
        ? { hashtags: { has: cleanTag }, creatorId: { notIn: out.creatorIds } }
        : {
            creatorId: { notIn: out.creatorIds },
            OR: [
              { caption: { contains: q, mode: 'insensitive' } },
              { hashtags: { has: cleanTag } },
              ...(matchedProfiles.length ? [{ creatorId: { in: matchedProfiles.map((c) => c.id) } }] : []),
            ],
          },
      orderBy: [{ viewsCount: 'desc' }, { createdAt: 'desc' }],
      take: 30,
    });

    // Enrich reels with creator data
    const creatorIds = [...new Set(reels.map(r => r.creatorId))];
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: creatorIds } },
      include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
    const creatorMap = new Map(creators.map(c => [c.id, c]));
    const enrichedReels = reels.map(r => ({
      ...r,
      creator: creatorMap.get(r.creatorId)?.user || null,
    }));

    // Find matching tags
    const matchingReels = await prisma.reel.findMany({
      take: 200,
      select: { hashtags: true },
      where: { hashtags: { isEmpty: false }, creatorId: { notIn: out.creatorIds } },
    });
    const tagMatches = new Map<string, number>();
    for (const r of matchingReels) {
      for (const tag of r.hashtags) {
        if (tag.includes(cleanTag)) {
          tagMatches.set(tag, (tagMatches.get(tag) || 0) + 1);
        }
      }
    }
    const tags = [...tagMatches.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));

    res.json({ users: await withCreatorFacts(users), reels: enrichedReels, tags });
  } catch (err) {
    next(err);
  }
});

// GET /api/search/explore?category=coding — the Explore surface.
// Mixed discovery grid: live + upcoming streams first, then trending reels.
// Category matches the content's own category OR the creator's (legacy rows
// predate per-content categories and fall back to creator.category).
searchRouter.get('/explore', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const category = (req.query.category as string || '').trim();
    const out = await leftOut(req.user?.userId);

    // Reel.creatorId is a CreatorProfile id with NO Prisma relation — the
    // category fallback + creator enrichment go through the profile map,
    // matching the manual-join pattern used by / (plain search) above.
    const categoryProfileIds = category
      ? (await prisma.creatorProfile.findMany({ where: { category }, select: { id: true } })).map((c) => c.id)
      : [];

    const [found, reels] = await Promise.all([
      prisma.stream.findMany({
        where: {
          status: { in: ['LIVE', 'SCHEDULED'] },
          streamType: 'PUBLIC',
          creatorId: { notIn: out.creatorIds },
          creator: { user: { hiddenFromPublic: false, username: { not: { startsWith: 'deleted_' } } } },
          ...(category ? { OR: [{ category }, { creator: { category } }] } : {}),
        },
        orderBy: [{ status: 'asc' }, { viewerCount: 'desc' }], // LIVE sorts before SCHEDULED
        take: 12,
        include: {
          creator: {
            select: { id: true, userId: true, category: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
          },
        },
      }),
      prisma.reel.findMany({
        where: category
          ? { creatorId: { notIn: out.creatorIds }, OR: [{ category }, { creatorId: { in: categoryProfileIds } }] }
          : { creatorId: { notIn: out.creatorIds } },
        orderBy: [{ viewsCount: 'desc' }, { createdAt: 'desc' }],
        take: 30,
      }),
    ]);

    const streams = await showsShownTo(req.user, found);

    // Enrich reels with creator data (manual join — see note above)
    const reelCreatorIds = [...new Set(reels.map((r) => r.creatorId))];
    const reelCreators = await prisma.creatorProfile.findMany({
      where: { id: { in: reelCreatorIds } },
      include: { user: { select: { username: true, displayName: true, avatarUrl: true } } },
    });
    const reelCreatorMap = new Map(reelCreators.map((c) => [c.id, c]));

    // The hand-curated Featured shelf — a human editor beats a ranking model
    // at this scale, and it costs one admin screen.
    const slots = await prisma.featuredSlot.findMany({ orderBy: { position: 'asc' } });
    const featuredProfiles = slots.length
      ? await prisma.creatorProfile.findMany({
          where: {
            id: { in: slots.map((s) => s.creatorId), notIn: out.creatorIds },
            userId: { notIn: await under18UserIds() },
            user: { hiddenFromPublic: false, avatarUrl: { not: null } },
          },
          select: {
            id: true, category: true, isLive: true,
            user: { select: { username: true, displayName: true, avatarUrl: true } },
          },
        })
      : [];
    const featuredMap = new Map(featuredProfiles.map((c) => [c.id, c]));
    const liveByCreator = new Map(
      (await prisma.stream.findMany({
        where: { status: 'LIVE', creatorId: { in: slots.map((s) => s.creatorId) } },
        select: { id: true, creatorId: true, viewerCount: true },
      })).map((s) => [s.creatorId, s])
    );
    const featured = slots
      .map((s) => {
        const c = featuredMap.get(s.creatorId);
        if (!c?.user) return null;
        const live = liveByCreator.get(s.creatorId);
        return {
          creatorId: c.id,
          username: c.user.username,
          displayName: c.user.displayName,
          avatarUrl: c.user.avatarUrl,
          category: c.category,
          isLive: !!live,
          liveStreamId: live?.id || null,
          viewerCount: live?.viewerCount || 0,
        };
      })
      .filter(Boolean);

    // Non-empty categories only — a chip with nothing behind it teaches the
    // visitor the app is dead. (Only computed for the unfiltered request.)
    let activeCategories: string[] | undefined;
    if (!category) {
      const cats = new Set<string>();
      for (const s of streams) {
        const c = s.category || s.creator?.category;
        if (c) cats.add(c);
      }
      const allReelCats = await prisma.reel.findMany({
        select: { category: true, creatorId: true },
        where: { category: { not: null }, creatorId: { notIn: out.creatorIds } },
        distinct: ['category'],
        take: 40,
      });
      for (const r of allReelCats) if (r.category) cats.add(r.category);
      for (const c of reelCreators) if (c.category) cats.add(c.category);
      activeCategories = [...cats];
    }

    res.json({
      featured,
      activeCategories,
      streams: streams.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        category: s.category || s.creator?.category || null,
        scheduledFor: s.scheduledFor,
        viewerCount: s.viewerCount,
        thumbnailUrl: s.thumbnailUrl,
        muxPlaybackId: s.muxPlaybackId,
        creator: {
          username: s.creator?.user?.username,
          displayName: s.creator?.user?.displayName,
          avatarUrl: s.creator?.user?.avatarUrl,
        },
      })),
      reels: reels.map((r) => {
        const c = reelCreatorMap.get(r.creatorId);
        return {
          id: r.id,
          thumbnailUrl: r.thumbnailUrl,
          muxPlaybackId: r.muxPlaybackId,
          videoUrl: r.muxPlaybackId ? null : r.videoUrl,
          caption: r.caption,
          category: r.category,
          viewsCount: r.viewsCount,
          likesCount: r.likesCount,
          creator: c ? { username: c.user?.username, displayName: c.user?.displayName } : null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});
