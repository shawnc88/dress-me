import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { invalidateHiddenCreators } from '../utils/moderation';
import { cancelStripeBilling, endEntitlements } from '../services/accountRemoval';
import { openPayoutReview } from '../services/paymentLedger';
import { ageStatuses } from '../services/ageCheck';
import { closedAccountsChanged, closedCreatorIds, closedUserIds, isClosed } from '../services/closedAccounts';
import { approveByHand, eraseIdCheck, idChecksForOwner, payoutIdCheckOn } from '../services/payoutIdCheck';
import { correctBirthDate } from '../services/birthDate';
import { readBirthDate } from './age';

export const adminRouter = Router();

// ─── One-time owner bootstrap ──────────────────────────────────────────────
// Promotes the platform owner to ADMIN while NO admin exists yet. Guards:
// (a) no-op once any ADMIN exists, (b) only the hardcoded owner email
// qualifies, (c) the owner's password still gates it via normal login.
const OWNER_EMAIL = 'stopresolutions1@gmail.com';
adminRouter.post('/bootstrap', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const admins = await prisma.user.count({ where: { role: 'ADMIN' } });
    if (admins > 0) return res.status(409).json({ error: 'An admin already exists' });
    const me = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    if (!me || me.email.toLowerCase() !== OWNER_EMAIL) {
      return res.status(403).json({ error: 'Not the platform owner' });
    }
    await prisma.user.update({ where: { id: me.id }, data: { role: 'ADMIN' } });
    res.json({ ok: true, role: 'ADMIN' });
  } catch (err) {
    next(err);
  }
});

// A token keeps the role it was issued with, so a demoted admin would stay one
// until it expires. Everything below works from the role in the database.
async function loadCurrentRole(req: Request, _res: Response, next: NextFunction) {
  try {
    const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { role: true } });
    if (!me) throw new AppError(401, 'Account not found');
    req.user = { ...req.user!, role: me.role };
    next();
  } catch (err) {
    next(err);
  }
}

// All admin routes require ADMIN or MODERATOR role
adminRouter.use(authenticate, loadCurrentRole, requireRole('ADMIN', 'MODERATOR'));

// GET /api/admin/dashboard — Overview stats
adminRouter.get('/dashboard', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [userCount, creatorCount, streamCount, reportCount, pendingReports, liveStreams] = await Promise.all([
      prisma.user.count(),
      prisma.creatorProfile.count(),
      prisma.stream.count(),
      prisma.report.count(),
      prisma.report.count({ where: { status: 'pending' } }),
      prisma.stream.count({ where: { status: 'LIVE' } }),
    ]);

    res.json({
      stats: { userCount, creatorCount, streamCount, reportCount, pendingReports, liveStreams },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/reports — List reports with filters
adminRouter.get('/reports', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = req.query.status as string | undefined;
    const cursor = req.query.cursor as string | undefined;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);

    const reports = await prisma.report.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    // Fetch reporter + target user info
    const userIds = new Set<string>();
    reports.forEach((r) => {
      userIds.add(r.reporterId);
      if (r.targetUserId) userIds.add(r.targetUserId);
    });

    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(userIds) } },
      select: { id: true, username: true, displayName: true, role: true, avatarUrl: true },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));

    const hasMore = reports.length > limit;
    const items = hasMore ? reports.slice(0, limit) : reports;

    res.json({
      reports: items.map((r) => ({
        ...r,
        reporter: userMap.get(r.reporterId) || null,
        targetUser: r.targetUserId ? userMap.get(r.targetUserId) || null : null,
      })),
      nextCursor: hasMore ? items[items.length - 1].id : null,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/reports/:id — Update report status
adminRouter.patch('/reports/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status } = z.object({
      status: z.enum(['reviewed', 'resolved', 'dismissed']),
    }).parse(req.body);

    const report = await prisma.report.update({
      where: { id: req.params.id },
      data: { status },
    });

    res.json({ report });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/users — List all users with search
adminRouter.get('/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const search = req.query.search as string | undefined;
    const role = req.query.role as string | undefined;
    const cursor = req.query.cursor as string | undefined;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);

    const where: any = {};
    if (search) {
      where.OR = [
        { username: { contains: search, mode: 'insensitive' } },
        { displayName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (role) where.role = role;
    // Owners see closed accounts, marked closed. Moderators don't: they may not be told why.
    const closed = await closedUserIds();
    if (req.user!.role !== 'ADMIN') where.id = { notIn: [...closed] };

    const users = await prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        role: true,
        isVerified: true,
        hiddenFromPublic: true,
        threadBalance: true,
        createdAt: true,
        creatorProfile: {
          select: { streams: { where: { status: 'LIVE' }, select: { id: true }, orderBy: { startedAt: 'desc' }, take: 1 } },
        },
        _count: { select: { posts: true, sentGifts: true, chatMessages: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = users.length > limit;
    const items = hasMore ? users.slice(0, limit) : users;
    // Owners only, and only the status: the date itself is never sent anywhere.
    const ages = req.user!.role === 'ADMIN' ? await ageStatuses(items.map((u) => u.id)) : null;

    res.json({
      users: items.map(({ creatorProfile, ...u }) => ({
        ...u,
        liveStreamId: creatorProfile?.streams[0]?.id ?? null,
        ...(ages ? { ageStatus: ages.get(u.id), closed: closed.has(u.id) } : {}),
      })),
      nextCursor: hasMore ? items[items.length - 1].id : null,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/users/:id — curation flags. Hidden users still log in and
// use the app normally; they just stop appearing in public lists. ADMIN or
// MODERATOR, same guard as the role patch (adminRouter.use above).
adminRouter.patch('/users/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { hiddenFromPublic } = z.object({
      hiddenFromPublic: z.boolean(),
    }).parse(req.body ?? {});

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { hiddenFromPublic },
      select: { id: true, username: true, displayName: true, hiddenFromPublic: true },
    });

    // Feeds resolve hidden creators through a 60 s cache (reels/stories carry
    // a bare creatorId with no relation to filter through) — drop it so the
    // switch takes effect on the next read instead of up to a minute later.
    invalidateHiddenCreators();

    res.json({ user });
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/users/:id/birth-date — put a wrong birth date right (owners only)
adminRouter.put('/users/:id/birth-date', requireRole('ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { year, month, day, closes } = readBirthDate(req.body);
    res.json({ ageStatus: await correctBirthDate(req.params.id, { year, month, day }, req.user!.userId, closes) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/users/:id/role — Change user role (promote/demote/suspend)
adminRouter.patch('/users/:id/role', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { role } = z.object({
      role: z.enum(['VIEWER', 'CREATOR', 'MODERATOR', 'ADMIN']),
    }).parse(req.body);

    // Only ADMIN can set ADMIN role
    if (role === 'ADMIN' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Only admins can promote to admin' });
    }

    // An owner's account is never closed, so this would open it without anyone looking at the birthday.
    if (role === 'ADMIN' && (await isClosed(req.params.id))) {
      return res.status(409).json({ error: 'This account is closed. Correct the birthday first.' });
    }

    // An ADMIN's role is only changed by another ADMIN. The condition sits in
    // the write, so a promotion landing at the same moment is respected.
    const { count } = await prisma.user.updateMany({
      where: { id: req.params.id, ...(req.user!.role === 'ADMIN' ? {} : { role: { not: 'ADMIN' as const } }) },
      data: { role: role as any },
    });
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, username: true, displayName: true, role: true },
    });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (count === 0) return res.status(403).json({ error: 'Only admins can change an admin' });

    res.json({ user });
  } catch (err) {
    next(err);
  }
});

/** Has money ever moved through this account, in either direction? */
async function hasMoneyHistory(userId: string): Promise<boolean> {
  const creator = await prisma.creatorProfile.findUnique({
    where: { userId },
    select: { id: true, threadBalance: true, totalEarnings: true },
  });
  if (creator && (creator.threadBalance > 0 || creator.totalEarnings > 0)) return true;
  const creatorId = creator?.id ?? '';
  const counts = await Promise.all([
    prisma.gift.count({ where: { OR: [{ senderId: userId }, { creatorId }] } }),
    prisma.threadPurchase.count({ where: { userId } }),
    prisma.payoutRequest.count({ where: { creatorId } }),
    prisma.giftPoolContribution.count({ where: { userId } }),
    prisma.fanSubscription.count({ where: { OR: [{ userId }, { creatorId }] } }),
    prisma.subscription.count({ where: { userId, providerSubscriptionId: { not: null } } }),
    prisma.plusGrant.count({ where: { OR: [{ granterId: userId }, { recipientUserId: userId }] } }),
    prisma.fanSubGrant.count({ where: { OR: [{ granterId: userId }, { recipientUserId: userId }, { creatorId }] } }),
    prisma.threadDrop.count({ where: { userId } }),
    prisma.creatorEarning.count({ where: { OR: [{ userId }, { creatorId }] } }),
  ]);
  return counts.some((c) => c > 0);
}

// DELETE /api/admin/users/:id — Delete a user (admin only). An account money
// has moved through is anonymized instead: its gifts carry the withdrawal hold
// and are how a later refund is traced, so those rows have to stay.
adminRouter.delete('/users/:id', requireRole('ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.params.id;

    // Prevent self-deletion
    if (userId === req.user!.userId) {
      return res.status(400).json({ error: 'Cannot delete yourself via admin' });
    }

    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { creatorProfile: { select: { id: true } } },
    });
    if (!target) return res.status(404).json({ error: 'User not found' });
    const keepLedger = await hasMoneyHistory(userId);
    const creatorId = target.creatorProfile?.id ?? '';
    if (keepLedger) {
      await cancelStripeBilling(userId, creatorId);
      await endEntitlements(prisma, userId, creatorId);
    }

    const marker = `deleted_${userId.slice(-10)}_${Date.now().toString(36)}`;
    const removeAccount = keepLedger
      ? [
          prisma.reel.deleteMany({ where: { creatorId } }),
          prisma.stream.updateMany({
            where: { creator: { userId }, status: { in: ['LIVE', 'SCHEDULED'] } },
            data: { status: 'ENDED' },
          }),
          prisma.creatorProfile.updateMany({
            where: { userId },
            data: { isLive: false, isOnboarded: false, category: 'deleted', socialLinks: null as any },
          }),
          prisma.user.update({
            where: { id: userId },
            data: {
              email: `${marker}@deleted.local`,
              username: marker.slice(0, 30),
              displayName: 'Deleted user',
              bio: null,
              avatarUrl: null,
              passwordHash: 'DELETED', // not a valid bcrypt hash — login will always fail
              deletedAt: new Date(),
              role: 'VIEWER',
              threadBalance: 0,
            },
          }),
        ]
      : [
          prisma.appleAccountToken.deleteMany({ where: { userId } }),
          prisma.creatorProfile.deleteMany({ where: { userId } }),
          prisma.user.delete({ where: { id: userId } }),
        ];

    await prisma.$transaction([
      prisma.ageCheck.deleteMany({ where: { userId } }),
      prisma.postComment.deleteMany({ where: { userId } }),
      prisma.postLike.deleteMany({ where: { userId } }),
      prisma.post.deleteMany({ where: { userId } }),
      prisma.giveawayEntry.deleteMany({ where: { userId } }),
      prisma.raffleEntry.deleteMany({ where: { subscriberUserId: userId } }),
      prisma.raffleWinner.deleteMany({ where: { subscriberUserId: userId } }),
      prisma.chatMessage.deleteMany({ where: { userId } }),
      prisma.notification.deleteMany({ where: { userId } }),
      prisma.feedEvent.deleteMany({ where: { userId } }),
      prisma.userFollow.deleteMany({ where: { followerId: userId } }),
      prisma.userFollow.deleteMany({ where: { creatorId: userId } }),
      prisma.userBlock.deleteMany({ where: { blockerId: userId } }),
      prisma.userBlock.deleteMany({ where: { blockedId: userId } }),
      prisma.report.deleteMany({ where: { reporterId: userId } }),
      prisma.subscription.deleteMany({ where: { userId } }),
      ...removeAccount,
    ]);
    closedAccountsChanged();
    if (creatorId) void eraseIdCheck(creatorId); // Stripe may be down: tried again every hour

    res.json({ deleted: true, anonymized: keepLedger });
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/admin/seed-channels — populate the platform with channel content ──
//
// Creates platform-owned "channel" creator accounts (clearly BWM-branded, not
// fake people) seeded with licensed free stock clips (Mixkit free license) so
// the feed and Explore read as alive from day one. Idempotent: reruns skip
// existing channels/reels. Real creator content gradually outranks these.
const SEED_CHANNELS: Array<{
  username: string; displayName: string; category: string; bio: string;
  reels: Array<{ url: string; caption: string; hashtags: string[] }>;
}> = [
  {
    username: 'bwm.music', displayName: 'BWM Music', category: 'music',
    bio: 'Live sessions, covers, and pure sound. The official music channel.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/424/424-1080.mp4', caption: 'Turn it up 🎶 Who should we feature next?', hashtags: ['music', 'live'] },
      { url: 'https://assets.mixkit.co/videos/42824/42824-1080.mp4', caption: 'Late night studio energy 🎧', hashtags: ['music', 'studio'] },
      { url: 'https://assets.mixkit.co/videos/42419/42419-1080.mp4', caption: 'Feel the bass 🔊', hashtags: ['music'] },
    ],
  },
  {
    username: 'bwm.cooking', displayName: 'BWM Cooking', category: 'cooking',
    bio: 'Cook-alongs and kitchen live streams. Bring your appetite.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/3806/3806-1080.mp4', caption: 'Dinner ideas incoming 🍳 Go live from YOUR kitchen', hashtags: ['cooking', 'food'] },
      { url: 'https://assets.mixkit.co/videos/43063/43063-1080.mp4', caption: 'Fresh flavors only 🍅', hashtags: ['cooking'] },
      { url: 'https://assets.mixkit.co/videos/43922/43922-1080.mp4', caption: 'Chef moves 🔪✨', hashtags: ['cooking', 'chef'] },
    ],
  },
  {
    username: 'bwm.fitness', displayName: 'BWM Fitness', category: 'fitness',
    bio: 'Train with us live. Form checks, workouts, and daily motivation.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/40788/40788-1080.mp4', caption: 'No excuses today 💪 Join a live workout', hashtags: ['fitness', 'workout'] },
      { url: 'https://assets.mixkit.co/videos/40248/40248-1080.mp4', caption: 'Push your limits 🏋️', hashtags: ['fitness'] },
    ],
  },
  {
    username: 'bwm.art', displayName: 'BWM Art', category: 'art',
    bio: 'Watch artists create in real time. Process over perfection.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/40310/40310-1080.mp4', caption: 'Every stroke tells a story 🎨', hashtags: ['art', 'painting'] },
      { url: 'https://assets.mixkit.co/videos/40322/40322-1080.mp4', caption: 'Live painting session — come watch the process', hashtags: ['art'] },
      { url: 'https://assets.mixkit.co/videos/41611/41611-1080.mp4', caption: 'Color therapy 🖌️', hashtags: ['art', 'creative'] },
    ],
  },
  {
    username: 'bwm.gaming', displayName: 'BWM Gaming', category: 'gaming',
    bio: 'Streams, clips, and clutch moments. Go live with your gameplay.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/43524/43524-1080.mp4', caption: 'Clutch or kick 🎮 Stream your runs live', hashtags: ['gaming'] },
      { url: 'https://assets.mixkit.co/videos/43527/43527-1080.mp4', caption: 'GG only 🕹️', hashtags: ['gaming', 'clips'] },
    ],
  },
  {
    username: 'bwm.dance', displayName: 'BWM Dance', category: 'chat',
    bio: 'Moves, vibes, and live dance sessions.',
    reels: [
      { url: 'https://assets.mixkit.co/videos/33899/33899-1080.mp4', caption: 'Catch this vibe 💃 Go live and show your moves', hashtags: ['dance', 'live'] },
      { url: 'https://assets.mixkit.co/videos/40369/40369-1080.mp4', caption: 'Feel the rhythm ✨', hashtags: ['dance'] },
    ],
  },
];

adminRouter.post('/seed-channels', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const bcrypt = (await import('bcryptjs')).default;
    const results: Array<{ channel: string; created: boolean; reels: number }> = [];

    for (const ch of SEED_CHANNELS) {
      let user = await prisma.user.findUnique({ where: { username: ch.username } });
      let created = false;
      if (!user) {
        user = await prisma.user.create({
          data: {
            username: ch.username,
            displayName: ch.displayName,
            email: `seed.${ch.username.replace(/\./g, '_')}@bewithme.live`,
            passwordHash: await bcrypt.hash(`Seed!${Math.random().toString(36).slice(2)}${Date.now()}`, 12),
            role: 'CREATOR',
            isVerified: true,
            bio: ch.bio,
          },
        });
        created = true;
      }

      let profile = await prisma.creatorProfile.findUnique({ where: { userId: user.id } });
      if (!profile) {
        profile = await prisma.creatorProfile.create({
          data: { userId: user.id, category: ch.category, isOnboarded: true },
        });
      }

      let reelCount = 0;
      for (const reel of ch.reels) {
        const existing = await prisma.reel.findFirst({
          where: { creatorId: profile.id, videoUrl: reel.url },
        });
        if (existing) continue;
        await prisma.reel.create({
          data: {
            creatorId: profile.id,
            videoUrl: reel.url,
            caption: reel.caption,
            category: ch.category,
            hashtags: reel.hashtags,
            viewsCount: 40 + Math.floor(Math.random() * 240),
            likesCount: 5 + Math.floor(Math.random() * 40),
          },
        });
        reelCount++;
      }
      results.push({ channel: ch.username, created, reels: reelCount });
    }

    res.json({ ok: true, results });
  } catch (err) {
    next(err);
  }
});

// ─── Payout queue (settled by hand via Wise/Payoneer) ──────────────────────
// Money ops are ADMIN-only — moderators can see the rest of /admin but not this.

interface GiftSourceRow {
  creatorId: string;
  giftedThreads: number;
  unpaidThreads: number;
  senders: number;
  unpaidSenders: number;
}

/**
 * Where a creator's gifts came from. "Unpaid" = the sender has no coin
 * purchase that stands: never bought, fully refunded, disputed, or a sandbox
 * test buy. Free coins exist, so this is a hint to look, not a verdict.
 */
async function giftSources(creatorIds: string[]): Promise<Map<string, GiftSourceRow>> {
  if (creatorIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<GiftSourceRow[]>`
    SELECT g."creatorId",
           SUM(g."threads")::float8 AS "giftedThreads",
           COALESCE(SUM(g."threads") FILTER (WHERE p."userId" IS NULL), 0)::float8 AS "unpaidThreads",
           COUNT(DISTINCT g."senderId")::int AS "senders",
           (COUNT(DISTINCT g."senderId") FILTER (WHERE p."userId" IS NULL))::int AS "unpaidSenders"
    FROM "Gift" g
    LEFT JOIN (
      SELECT DISTINCT "userId" FROM "ThreadPurchase"
      WHERE "status" IN ('completed', 'partially_refunded')
        AND LOWER(COALESCE("environment", '')) NOT IN ('sandbox', 'xcode', 'localtesting', 'test')
    ) p ON p."userId" = g."senderId"
    WHERE g."creatorId" = ANY(${creatorIds})
    GROUP BY g."creatorId"`;
  return new Map(rows.map((r) => [r.creatorId, r]));
}

/**
 * How many of these flags' Threads sit behind a hold that was still running at
 * `asOf`. A payout request made then could not include them.
 */
async function heldBehindFlags(
  client: { gift: { groupBy: Function } },
  creatorId: string,
  buyerIds: Array<string | null>,
  asOf: Date,
): Promise<Map<string, number>> {
  const senders = [...new Set(buyerIds.filter((id): id is string => !!id))];
  if (senders.length === 0) return new Map();
  const rows: Array<{ senderId: string; _sum: { threads: number | null } }> = await client.gift.groupBy({
    by: ['senderId'],
    where: { creatorId, senderId: { in: senders }, holdUntil: { gt: asOf } },
    _sum: { threads: true },
  });
  return new Map(rows.map((r) => [r.senderId, r._sum.threads ?? 0]));
}

// GET /api/admin/payouts?status=PENDING — queue + recent history
adminRouter.get('/payouts', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const requests = await prisma.payoutRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: [...new Set(requests.map(r => r.creatorId))] } },
      select: { id: true, user: { select: { username: true, displayName: true, email: true } } },
    });
    const closed = await closedCreatorIds();
    const creatorMap = new Map(creators.map(c => [c.id, { ...c.user, ...(closed.has(c.id) ? { closed: true } : {}) }]));
    const pendingCreators = [...new Set(requests.filter(r => r.status === 'PENDING').map(r => r.creatorId))];
    const idCheckOn = payoutIdCheckOn();
    const [sources, flags, idChecks] = await Promise.all([
      giftSources(pendingCreators),
      prisma.payoutReviewFlag.findMany({
        where: { creatorId: { in: pendingCreators }, status: 'OPEN' },
        orderBy: { createdAt: 'asc' },
        select: { creatorId: true, paymentKey: true, buyerId: true, reason: true, amountCents: true, threads: true, createdAt: true },
      }),
      idCheckOn ? idChecksForOwner(pendingCreators) : null,
    ]);
    // One PENDING request per creator, so this runs once for each.
    const held = new Map<string, Map<string, number>>();
    for (const r of requests) {
      const buyers = r.status === 'PENDING' ? flags.filter(f => f.creatorId === r.creatorId).map(f => f.buyerId) : [];
      if (buyers.length) held.set(r.id, await heldBehindFlags(prisma, r.creatorId, buyers, r.createdAt));
    }
    res.json({
      requests: requests.map(r => {
        const creator = creatorMap.get(r.creatorId) || null;
        if (r.status !== 'PENDING') return { ...r, creator };
        // Read from the flags themselves: a refund can land after the request.
        const reviewFlags = flags
          .filter(f => f.creatorId === r.creatorId)
          .map(({ buyerId, ...f }) => ({
            ...f,
            heldThreads: Math.min(f.threads, held.get(r.id)?.get(buyerId ?? '') ?? 0),
          }));
        return {
          ...r,
          creator,
          giftSources: sources.get(r.creatorId) || null,
          reviewFlags,
          needsReview: reviewFlags.length > 0,
          reviewAmountCents: reviewFlags.reduce((s, f) => s + f.amountCents, 0),
          ...(idChecks ? { idCheck: idChecks.get(r.creatorId) } : {}),
        };
      }),
      ...(idCheckOn ? { idCheckOn } : {}),
      pendingTotalCents: requests.filter(r => r.status === 'PENDING').reduce((s, r) => s + r.amountCents, 0),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/payouts/:id/paid — record the sent transfer. With open refund
// flags the admin sends back the flagged amount they saw; if it has grown
// since, the request is refused so they look again. While the ID check is on,
// paying someone not checked needs `acknowledgedNoIdCheck`.
adminRouter.post('/payouts/:id/paid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const reference = typeof req.body?.reference === 'string' ? req.body.reference.slice(0, 120) : null;
    const acknowledgedCents = typeof req.body?.acknowledgedReviewCents === 'number' ? req.body.acknowledgedReviewCents : null;
    const updated = await prisma.$transaction(async (tx) => {
      const reqRow = await tx.payoutRequest.findUnique({ where: { id: req.params.id } });
      if (!reqRow) throw new AppError(404, 'Payout request not found');
      // Holds the creator's payout lock, so no refund flag can slip in below.
      const review = await openPayoutReview(tx, reqRow.creatorId);
      const now = new Date();
      // Settling is one conditional write: of two clicks, only one can win.
      const { count } = await tx.payoutRequest.updateMany({
        where: { id: reqRow.id, status: 'PENDING' },
        data: {
          status: 'PAID',
          reference,
          paidAt: now,
          ...review,
          ...(review.needsReview ? { reviewedAt: now, reviewedBy: req.user!.userId } : {}),
        },
      });
      if (count === 0) throw new AppError(409, 'This payout was already settled.').withCode('ALREADY_SETTLED');
      const idCheck = payoutIdCheckOn() ? (await idChecksForOwner([reqRow.creatorId])).get(reqRow.creatorId)! : null;
      if (idCheck && idCheck.status !== 'checked' && idCheck.status !== 'by_hand') {
        if (req.body?.acknowledgedNoIdCheck !== idCheck.status) {
          throw new AppError(409, idCheck.status === 'under_18'
            ? "Stripe's ID check says this creator is under 18. Look into it before paying."
            : idCheck.status === 'age_refused' ? 'Stripe turned this creator away because of their age. Look into it before paying.'
              : "This creator's ID has not been checked. Look into it before paying.")
            .withCode('ID_CHECK_MISSING', { idCheck: idCheck.status });
        }
        logger.info(`Payout ${reqRow.id} paid without an ID check by owner ${req.user!.userId}`);
      }
      if (review.needsReview) {
        if (acknowledgedCents !== review.reviewAmountCents) {
          throw new AppError(409, 'Some of these earnings came from refunded, disputed or test payments. Review before paying.')
            .withCode('REVIEW_REQUIRED', { reviewAmountCents: review.reviewAmountCents, reviewReason: review.reviewReason });
        }
        // Gifts still on hold when this was requested are not in it. Their
        // flags stay open for the request that does include them.
        const open = await tx.payoutReviewFlag.findMany({
          where: { creatorId: reqRow.creatorId, status: 'OPEN' },
          select: { id: true, buyerId: true },
        });
        const held = await heldBehindFlags(tx, reqRow.creatorId, open.map((f) => f.buyerId), reqRow.createdAt);
        await tx.payoutReviewFlag.updateMany({
          where: { id: { in: open.filter((f) => !held.get(f.buyerId ?? '')).map((f) => f.id) } },
          data: { status: 'RESOLVED', resolvedBy: req.user!.userId, resolvedAt: now, note: `Paid with request ${reqRow.id}` },
        });
      }
      // totalEarnings = realized, paid-out money — credited here, not at request time.
      await tx.creatorProfile.updateMany({
        where: { id: reqRow.creatorId },
        data: { totalEarnings: { increment: reqRow.amountCents } },
      });
      return tx.payoutRequest.findUnique({ where: { id: reqRow.id } });
    });
    res.json({ ok: true, request: updated });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/payouts/:id/reject — refund the escrowed threads
adminRouter.post('/payouts/:id/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : null;
    const updated = await prisma.$transaction(async (tx) => {
      const reqRow = await tx.payoutRequest.findUnique({ where: { id: req.params.id } });
      if (!reqRow) throw new AppError(404, 'Payout request not found');
      const { count } = await tx.payoutRequest.updateMany({
        where: { id: reqRow.id, status: 'PENDING' },
        data: { status: 'REJECTED', note },
      });
      if (count === 0) throw new AppError(409, 'This payout was already settled.').withCode('ALREADY_SETTLED');
      await tx.creatorProfile.updateMany({
        where: { id: reqRow.creatorId },
        data: { threadBalance: { increment: reqRow.threads } },
      });
      return tx.payoutRequest.findUnique({ where: { id: reqRow.id } });
    });
    res.json({ ok: true, request: updated });
  } catch (err) {
    next(err);
  }
});

// ─── ID check before a payout ──────────────────────────────────────────────

const idCheckOf = async (creatorId: string) => {
  const { user } = await prisma.creatorProfile.findUniqueOrThrow({ where: { id: creatorId }, select: { user: { select: { username: true, displayName: true } } } });
  const closed = (await closedCreatorIds()).has(creatorId);
  return { creatorId, ...user, ...(closed ? { closed } : {}), idCheck: (await idChecksForOwner([creatorId])).get(creatorId) };
};

// GET /api/admin/id-checks/:username — whether this creator may be paid. Only the result, nothing from the ID.
adminRouter.get('/id-checks/:username', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const username = req.params.username.trim().replace(/^@/, '');
    const named = (name: object) => prisma.creatorProfile.findMany({ where: { user: { username: name, deletedAt: null } }, select: { id: true }, take: 2 });
    // Two people's names can differ only in capitals. The exact one wins, and a guess between two is never made.
    let found = await named({ equals: username });
    // Ignoring capitals makes the database read _ and % as "anything", so they are escaped.
    if (!found.length) found = await named({ equals: username.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' });
    if (!found.length) throw new AppError(404, 'No creator has that username.');
    if (found.length > 1) throw new AppError(409, 'More than one creator has that name. Type it with the same capital letters they use.');
    res.json(await idCheckOf(found[0].id));
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/id-checks/:creatorId — mark the person the owner was shown as checked by hand. Kept with who did it and when.
adminRouter.post('/id-checks/:creatorId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    if (!payoutIdCheckOn()) throw new AppError(409, 'The ID check is switched off.');
    const { creatorId } = req.params;
    if (!(await prisma.creatorProfile.count({ where: { id: creatorId, user: { deletedAt: null } } }))) throw new AppError(404, 'That creator is not here any more.');
    // It can't be undone, and would only count once the account opens: whoever opens it looks at the birthday first.
    if ((await closedCreatorIds()).has(creatorId)) throw new AppError(409, 'This account is closed. Correct the birthday first.');
    await approveByHand(creatorId, req.user!.userId, req.body?.acknowledgedAgeRefused === true);
    res.json(await idCheckOf(creatorId));
  } catch (err) {
    next(err);
  }
});

// ─── Featured shelf (hand-curated Explore/editorial slots) ─────────────────

// GET /api/admin/founding-applications — the founding-creator inbox,
// newest first. Public form writes; only staff read it.
adminRouter.get('/founding-applications', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 200);
    const applications = await prisma.foundingApplication.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    res.json({ applications });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/featured — current ordered list + creator info
adminRouter.get('/featured', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slots = await prisma.featuredSlot.findMany({ orderBy: { position: 'asc' } });
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: slots.map(s => s.creatorId) } },
      select: { id: true, isLive: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
    });
    const closed = await closedCreatorIds();
    const map = new Map(creators
      .filter(c => req.user!.role === 'ADMIN' || !closed.has(c.id))
      .map(c => [c.id, { ...c, ...(closed.has(c.id) ? { closed: true } : {}) }]));
    res.json({ slots: slots.map(s => ({ ...s, creator: map.get(s.creatorId) || null })) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/featured — replace the whole ordered list (it's a short,
// hand-curated shelf; wholesale replace beats fiddly per-slot edits)
adminRouter.put('/featured', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const ids: unknown = req.body?.creatorIds;
    if (!Array.isArray(ids) || ids.length > 12 || ids.some(i => typeof i !== 'string')) {
      return res.status(400).json({ error: 'creatorIds: string[] (max 12) required' });
    }
    const valid = await prisma.creatorProfile.findMany({
      where: { id: { in: ids as string[] } },
      select: { id: true },
    });
    const validSet = new Set(valid.map(v => v.id));
    const ordered = (ids as string[]).filter(i => validSet.has(i));
    await prisma.$transaction([
      prisma.featuredSlot.deleteMany({}),
      ...(ordered.length
        ? [prisma.featuredSlot.createMany({ data: ordered.map((creatorId, i) => ({ creatorId, position: i })) })]
        : []),
    ]);
    res.json({ ok: true, count: ordered.length });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/creators?search= — creator picker for the Featured shelf
adminRouter.get('/creators', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const creators = await prisma.creatorProfile.findMany({
      where: {
        id: { notIn: [...(await closedCreatorIds())] },
        ...(search
          ? { user: { OR: [
              { username: { contains: search, mode: 'insensitive' } },
              { displayName: { contains: search, mode: 'insensitive' } },
            ] } }
          : {}),
      },
      orderBy: { totalEarnings: 'desc' },
      take: 20,
      select: { id: true, category: true, isLive: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
    });
    res.json({ creators: creators.filter(c => c.user) });
  } catch (err) {
    next(err);
  }
});
