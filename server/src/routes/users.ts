import { importYouTubeFor, clearImported, resolvePastedLink } from '../services/socialImport';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma, rawPrisma, avatarColumnFor, loadStoredImage } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { FREE_REPLAY_DAYS } from './replays';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import multer from 'multer';

export const userRouter = Router();

const stripe = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' })
  : null;

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new AppError(400, 'Only JPEG, PNG, and WebP images are allowed') as any);
    }
  },
});

const updateProfileSchema = z.object({
  displayName: z.string().min(1).max(50).optional(),
  bio: z.string().max(500).optional(),
  avatarUrl: z.string().max(5000000).optional().nullable(), // Allow base64 data URLs
  // Creator's handles elsewhere. Stored as bare handles, never free-form URLs,
  // so the profile can only ever link to the three platforms themselves.
  socialLinks: z
    .object({
      instagram: z.string().max(120),
      tiktok: z.string().max(120),
      youtube: z.string().max(120),
    })
    .partial()
    .optional(),
});

const SOCIAL_KEYS = ['instagram', 'tiktok', 'youtube'] as const;

/** "https://instagram.com/chef.dana/" or "@chef.dana" -> "chef.dana"; junk -> dropped. */
function cleanSocialLinks(input: Partial<Record<(typeof SOCIAL_KEYS)[number], string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SOCIAL_KEYS) {
    const raw = (input[key] || '').trim();
    if (!raw) continue;
    const handle = raw
      .replace(/^https?:\/\/(www\.)?[^/]+\//i, '')
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .replace(/^@/, '');
    if (/^[A-Za-z0-9._-]{1,60}$/.test(handle)) out[key] = handle;
  }
  return out;
}

// GET /api/users/me/checklist — which first steps this account has done.
// Drives the in-app "Get set up" walkthrough; every flag comes from real data.
userRouter.get('/me/checklist', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { avatarUrl: true, role: true, creatorProfile: { select: { id: true } } },
    });
    if (!user) throw new AppError(404, 'User not found');
    const creatorId = user.creatorProfile?.id;
    const [posts, reels, lives] = await Promise.all([
      prisma.post.count({ where: { userId } }),
      creatorId ? prisma.reel.count({ where: { creatorId } }) : 0,
      // Scheduling a show is not going live: count only streams that started.
      creatorId ? prisma.stream.count({ where: { creatorId, status: { in: ['LIVE', 'ENDED'] } } }) : 0,
    ]);
    res.json({
      isCreator: user.role === 'CREATOR' || user.role === 'ADMIN',
      photo: !!user.avatarUrl,
      post: posts > 0,
      reel: reels > 0,
      live: lives > 0,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/:id/avatar — the stored profile photo as a real, cacheable image.
// The link carries a version, so a new photo gets a new link and this can cache hard.
const AVATAR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
userRouter.get('/:id/avatar', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const row = await rawPrisma.user.findUnique({ where: { id: req.params.id }, select: { avatarUrl: true } });
    const stored = await loadStoredImage(`avatar:${req.params.id}`, row?.avatarUrl);
    if (!stored) return res.status(404).end();
    if (!stored.startsWith('data:')) return res.redirect(302, stored);
    const comma = stored.indexOf(',');
    const mime = stored.slice(5, comma).split(';')[0].toLowerCase();
    if (comma < 0 || !AVATAR_TYPES.has(mime)) return res.status(404).end();
    const bytes = Buffer.from(stored.slice(comma + 1), 'base64');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(bytes);
  } catch (err) {
    next(err);
  }
});

// POST /api/users/avatar — Upload profile picture
userRouter.post(
  '/avatar',
  authenticate,
  avatarUpload.single('avatar'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new AppError(400, 'Image is required');
      }

      const base64 = req.file.buffer.toString('base64');
      const avatarUrl = await avatarColumnFor(req.user!.userId, `data:${req.file.mimetype};base64,${base64}`);

      const user = await prisma.user.update({
        where: { id: req.user!.userId },
        data: { avatarUrl },
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          bio: true,
          role: true,
          threadBalance: true,
          createdAt: true,
          email: true,
        },
      });

      res.json({ user });
    } catch (err) {
      next(err);
    }
  }
);

userRouter.get('/profile/:username', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { username: req.params.username },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        bio: true,
        role: true,
        createdAt: true,
        creatorProfile: {
          // isOnboarded gates the off-live Gift button: Threads piling up on
          // someone with no payout method is a liability we can't settle.
          select: { id: true, category: true, isLive: true, isOnboarded: true, totalEarnings: true, socialLinks: true },
        },
      },
    });
    if (!user) throw new AppError(404, 'User not found');

    const isCreator = user.role === 'CREATOR' || user.role === 'ADMIN';
    const creatorId = user.creatorProfile?.id;

    // Fetch counts in parallel
    const [followerCount, reels, posts, liveStream, totalLikes] = await Promise.all([
      creatorId
        ? prisma.userFollow.count({ where: { creatorId } })
        : 0,
      creatorId
        ? prisma.reel.findMany({
            where: { creatorId },
            orderBy: { createdAt: 'desc' },
            take: 30,
            select: { id: true, muxPlaybackId: true, thumbnailUrl: true, viewsCount: true, likesCount: true, caption: true },
          })
        : [],
      prisma.post.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, imageUrl: true, caption: true },
      }),
      creatorId
        ? prisma.stream.findFirst({
            where: { creatorId, status: 'LIVE' },
            select: { id: true, title: true, viewerCount: true },
          })
        : null,
      creatorId
        ? prisma.reel.aggregate({ where: { creatorId }, _sum: { likesCount: true } })
        : { _sum: { likesCount: 0 } },
    ]);

    // Next scheduled show — the appointment-viewing hook on the profile header.
    const nextShow = creatorId && !liveStream
      ? await prisma.stream.findFirst({
          where: { creatorId, status: 'SCHEDULED', scheduledFor: { gte: new Date() } },
          orderBy: { scheduledFor: 'asc' },
          select: { id: true, title: true, scheduledFor: true },
        })
      : null;

    // Their latest uploads elsewhere (imported links, newest first).
    const externalPosts = creatorId
      ? await prisma.externalPost.findMany({
          where: { creatorId },
          orderBy: { publishedAt: 'desc' },
          take: 12,
          select: { id: true, platform: true, url: true, title: true, thumbnailUrl: true, publishedAt: true },
        })
      : [];

    // Past lives: every recorded show stays on the profile. The last
    // FREE_REPLAY_DAYS are open to everyone; older ones are a Plus perk, so
    // they ride along as a locked tile with no still (the still's address is
    // the recording's address).
    const endedShows = creatorId
      ? await prisma.stream.findMany({
          // Members-only shows never lend their stills to a public page.
          where: { creatorId, status: 'ENDED', streamType: 'PUBLIC', replayUrl: { not: null } },
          orderBy: { endedAt: 'desc' },
          take: 18,
          select: { id: true, title: true, endedAt: true, peakViewers: true, replayUrl: true },
        })
      : [];
    const freeSince = Date.now() - FREE_REPLAY_DAYS * 24 * 60 * 60 * 1000;
    const pastLives = endedShows.map((s) => {
      const free = !!s.endedAt && s.endedAt.getTime() >= freeSince;
      const playbackId = /stream\.mux\.com\/([^./?]+)/.exec(s.replayUrl || '')?.[1] || null;
      return {
        id: s.id,
        title: s.title,
        endedAt: s.endedAt,
        peakViewers: s.peakViewers,
        free,
        thumbUrl: free && playbackId
          ? `https://image.mux.com/${playbackId}/thumbnail.jpg?time=2&width=240&height=426&fit_mode=crop`
          : null,
      };
    });

    res.json({
      externalPosts,
      pastLives,
      user: {
        ...user,
        // totalEarnings is read above for the owner-only `earnings` field;
        // it must never ride along in the public creatorProfile.
        creatorProfile: user.creatorProfile
          ? { id: user.creatorProfile.id, category: user.creatorProfile.category, isLive: user.creatorProfile.isLive, isOnboarded: user.creatorProfile.isOnboarded, socialLinks: user.creatorProfile.socialLinks }
          : null,
        isCreator,
        followerCount,
        totalLikes: totalLikes._sum.likesCount || 0,
        reelCount: (reels as any[]).length,
        earnings: isCreator && req.user?.userId === user.id ? (user.creatorProfile?.totalEarnings || 0) / 100 : undefined,
      },
      reels,
      posts,
      liveStream,
      nextShow,
    });
  } catch (err) {
    next(err);
  }
});

userRouter.patch('/me', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { displayName, bio, avatarUrl, socialLinks } = updateProfileSchema.parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user!.userId },
      data: { displayName, bio, avatarUrl: await avatarColumnFor(req.user!.userId, avatarUrl) },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        bio: true,
        role: true,
        threadBalance: true,
        createdAt: true,
        email: true,
      },
    });
    // Only creators have somewhere to store links; viewers' input is ignored.
    let savedLinks: Record<string, string> | undefined;
    if (socialLinks) {
      savedLinks = cleanSocialLinks(socialLinks);
      const before = await prisma.creatorProfile.findUnique({
        where: { userId: req.user!.userId },
        select: { id: true, socialLinks: true },
      });
      if (before) {
        await prisma.creatorProfile.update({ where: { id: before.id }, data: { socialLinks: savedLinks } });
        // YouTube handle added or changed: drop the old channel's videos and
        // pull the new one's in the background (never blocks the save).
        const oldYt = (before.socialLinks as Record<string, string> | null)?.youtube;
        if (oldYt !== savedLinks.youtube) {
          const creatorId = before.id;
          const newYt = savedLinks.youtube;
          void clearImported(creatorId, 'youtube')
            .then(() => (newYt ? importYouTubeFor(creatorId, newYt) : 0))
            .catch(() => {});
        }
      }
    }
    res.json({ user, socialLinks: savedLinks });
  } catch (err) {
    next(err);
  }
});

userRouter.patch('/profile', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { displayName, bio, avatarUrl } = updateProfileSchema.parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user!.userId },
      data: { displayName, bio, avatarUrl: await avatarColumnFor(req.user!.userId, avatarUrl) },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        bio: true,
      },
    });
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

// POST /api/users/me/links — a creator pastes one post URL from Instagram,
// TikTok or YouTube and it appears on their profile.
userRouter.post('/me/links', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { url } = z.object({ url: z.string().min(8).max(500) }).parse(req.body);
    const creator = await prisma.creatorProfile.findUnique({ where: { userId: req.user!.userId }, select: { id: true } });
    if (!creator) throw new AppError(403, 'Only creators can add posts');
    const count = await prisma.externalPost.count({ where: { creatorId: creator.id } });
    if (count >= 60) throw new AppError(400, 'You have reached the limit of 60 linked posts. Remove one first.');
    const link = await resolvePastedLink(url);
    if (!link) throw new AppError(400, 'Paste a link to a post on Instagram, TikTok or YouTube.');
    const existing = await prisma.externalPost.findUnique({
      where: { platform_externalId: { platform: link.platform, externalId: link.externalId } },
      select: { id: true, creatorId: true },
    });
    if (existing) {
      throw new AppError(409, existing.creatorId === creator.id ? 'That post is already on your profile.' : 'That post is already linked to another profile.');
    }
    const post = await prisma.externalPost.create({
      data: { creatorId: creator.id, ...link, publishedAt: new Date() },
      select: { id: true, platform: true, url: true, title: true, thumbnailUrl: true, publishedAt: true },
    });
    res.status(201).json({ post });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/me/links/:id — remove one of your own linked posts.
userRouter.delete('/me/links/:id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({ where: { userId: req.user!.userId }, select: { id: true } });
    if (!creator) throw new AppError(403, 'Only creators can remove posts');
    const { count } = await prisma.externalPost.deleteMany({ where: { id: req.params.id, creatorId: creator.id } });
    if (count === 0) throw new AppError(404, 'Post not found');
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/me — Delete account (App Store Guideline 5.1.1(v))
// Uses anonymization rather than hard-delete so non-cascading FK relations
// (gifts sent, DMs sent) stay referentially valid for other users.
userRouter.delete('/me', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { confirm } = z.object({ confirm: z.literal('DELETE') }).parse(req.body);
    void confirm;

    const userId = req.user!.userId;

    // 1. Cancel Stripe subs where this user is the PAYER (fan)
    if (stripe) {
      const payerSubs = await prisma.fanSubscription.findMany({
        where: { userId, provider: 'STRIPE', status: { in: ['ACTIVE', 'PAST_DUE'] }, providerSubscriptionId: { not: null } },
        select: { providerSubscriptionId: true },
      });
      for (const s of payerSubs) {
        if (!s.providerSubscriptionId) continue;
        try {
          await stripe.subscriptions.cancel(s.providerSubscriptionId);
        } catch (err: any) {
          if (err?.code !== 'resource_missing') {
            logger.error(`Stripe cancel failed for ${s.providerSubscriptionId}: ${err.message}`);
          }
        }
      }
    }

    // 2. If user is a creator, cancel subs where they are the RECIPIENT
    const creator = await prisma.creatorProfile.findUnique({ where: { userId } });
    if (creator) {
      if (stripe) {
        const recipientSubs = await prisma.fanSubscription.findMany({
          where: { creatorId: creator.id, provider: 'STRIPE', status: { in: ['ACTIVE', 'PAST_DUE'] }, providerSubscriptionId: { not: null } },
          select: { providerSubscriptionId: true },
        });
        for (const s of recipientSubs) {
          if (!s.providerSubscriptionId) continue;
          try {
            await stripe.subscriptions.cancel(s.providerSubscriptionId);
          } catch (err: any) {
            if (err?.code !== 'resource_missing') {
              logger.error(`Stripe cancel failed for ${s.providerSubscriptionId}: ${err.message}`);
            }
          }
        }
      }
      await prisma.fanSubscription.updateMany({
        where: { creatorId: creator.id, status: { in: ['ACTIVE', 'PAST_DUE', 'INCOMPLETE'] } },
        data: { status: 'CANCELED', endsAt: new Date() },
      });
    }

    // 3. Cancel user's own fan subs (as payer) in the DB
    await prisma.fanSubscription.updateMany({
      where: { userId, status: { in: ['ACTIVE', 'PAST_DUE', 'INCOMPLETE'] } },
      data: { status: 'CANCELED', endsAt: new Date() },
    });

    // 4. Anonymize PII. Use cuid-like deleted markers so unique constraints still hold.
    const marker = `deleted_${userId.slice(-10)}_${Date.now().toString(36)}`;
    await prisma.user.update({
      where: { id: userId },
      data: {
        email: `${marker}@deleted.local`,
        username: marker.slice(0, 30),
        displayName: 'Deleted user',
        bio: null,
        avatarUrl: await avatarColumnFor(userId, null),
        passwordHash: 'DELETED', // not a valid bcrypt hash — login will always fail
        role: 'VIEWER',
        threadBalance: 0,
      },
    });

    // 5. Tear down creator artifacts that must stop being discoverable
    if (creator) {
      await prisma.creatorProfile.update({
        where: { id: creator.id },
        data: { isLive: false, isOnboarded: false, category: 'deleted', socialLinks: null as any },
      });
      await prisma.stream.updateMany({
        where: { creatorId: creator.id, status: { in: ['LIVE', 'SCHEDULED'] } },
        data: { status: 'ENDED' },
      });
      // Reels would otherwise keep surfacing in feeds as "Deleted user" cards
      // (likes/comments cascade at the DB level).
      await prisma.reel.deleteMany({ where: { creatorId: creator.id } });
    }

    logger.info(`Account anonymized: userId=${userId}`);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
