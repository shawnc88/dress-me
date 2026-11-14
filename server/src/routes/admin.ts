import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { invalidateHiddenCreators } from '../utils/moderation';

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

// All admin routes require ADMIN or MODERATOR role
adminRouter.use(authenticate, requireRole('ADMIN', 'MODERATOR'));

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
        _count: { select: { posts: true, sentGifts: true, chatMessages: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = users.length > limit;
    const items = hasMore ? users.slice(0, limit) : users;

    res.json({
      users: items,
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

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { role: role as any },
      select: { id: true, username: true, displayName: true, role: true },
    });

    res.json({ user });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/admin/users/:id — Delete a user (admin only)
adminRouter.delete('/users/:id', requireRole('ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.params.id;

    // Prevent self-deletion
    if (userId === req.user!.userId) {
      return res.status(400).json({ error: 'Cannot delete yourself via admin' });
    }

    await prisma.$transaction([
      prisma.postComment.deleteMany({ where: { userId } }),
      prisma.postLike.deleteMany({ where: { userId } }),
      prisma.post.deleteMany({ where: { userId } }),
      prisma.giveawayEntry.deleteMany({ where: { userId } }),
      prisma.raffleEntry.deleteMany({ where: { subscriberUserId: userId } }),
      prisma.raffleWinner.deleteMany({ where: { subscriberUserId: userId } }),
      prisma.chatMessage.deleteMany({ where: { userId } }),
      prisma.gift.deleteMany({ where: { senderId: userId } }),
      prisma.notification.deleteMany({ where: { userId } }),
      prisma.feedEvent.deleteMany({ where: { userId } }),
      prisma.userFollow.deleteMany({ where: { followerId: userId } }),
      prisma.userFollow.deleteMany({ where: { creatorId: userId } }),
      prisma.userBlock.deleteMany({ where: { blockerId: userId } }),
      prisma.userBlock.deleteMany({ where: { blockedId: userId } }),
      prisma.report.deleteMany({ where: { reporterId: userId } }),
      prisma.subscription.deleteMany({ where: { userId } }),
      prisma.creatorProfile.deleteMany({ where: { userId } }),
      prisma.user.delete({ where: { id: userId } }),
    ]);

    res.json({ deleted: true });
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
      { url: 'https://assets.mixkit.co/videos/33936/33936-720.mp4', caption: 'Feel the bass 🔊', hashtags: ['music'] },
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
      { url: 'https://assets.mixkit.co/videos/23056/23056-720.mp4', caption: 'No excuses today 💪 Join a live workout', hashtags: ['fitness', 'workout'] },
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
    const creatorMap = new Map(creators.map(c => [c.id, c.user]));
    res.json({
      requests: requests.map(r => ({ ...r, creator: creatorMap.get(r.creatorId) || null })),
      pendingTotalCents: requests.filter(r => r.status === 'PENDING').reduce((s, r) => s + r.amountCents, 0),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/payouts/:id/paid — record the sent transfer
adminRouter.post('/payouts/:id/paid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Admin only' });
    const reference = typeof req.body?.reference === 'string' ? req.body.reference.slice(0, 120) : null;
    const updated = await prisma.$transaction(async (tx) => {
      const reqRow = await tx.payoutRequest.findUnique({ where: { id: req.params.id } });
      if (!reqRow) throw new Error('Payout request not found');
      if (reqRow.status !== 'PENDING') throw new Error(`Already ${reqRow.status}`);
      // totalEarnings = realized, paid-out money — credited here, not at request time.
      await tx.creatorProfile.update({
        where: { id: reqRow.creatorId },
        data: { totalEarnings: { increment: reqRow.amountCents } },
      });
      return tx.payoutRequest.update({
        where: { id: reqRow.id },
        data: { status: 'PAID', reference, paidAt: new Date() },
      });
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
      if (!reqRow) throw new Error('Payout request not found');
      if (reqRow.status !== 'PENDING') throw new Error(`Already ${reqRow.status}`);
      await tx.creatorProfile.update({
        where: { id: reqRow.creatorId },
        data: { threadBalance: { increment: reqRow.threads } },
      });
      return tx.payoutRequest.update({
        where: { id: reqRow.id },
        data: { status: 'REJECTED', note },
      });
    });
    res.json({ ok: true, request: updated });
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
adminRouter.get('/featured', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const slots = await prisma.featuredSlot.findMany({ orderBy: { position: 'asc' } });
    const creators = await prisma.creatorProfile.findMany({
      where: { id: { in: slots.map(s => s.creatorId) } },
      select: { id: true, isLive: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
    });
    const map = new Map(creators.map(c => [c.id, c]));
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
      where: search
        ? { user: { OR: [
            { username: { contains: search, mode: 'insensitive' } },
            { displayName: { contains: search, mode: 'insensitive' } },
          ] } }
        : undefined,
      orderBy: { totalEarnings: 'desc' },
      take: 20,
      select: { id: true, category: true, isLive: true, user: { select: { username: true, displayName: true, avatarUrl: true } } },
    });
    res.json({ creators: creators.filter(c => c.user) });
  } catch (err) {
    next(err);
  }
});
