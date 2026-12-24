import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { hideClosed } from '../middleware/hideClosed';
import { getBlockedUserIds } from '../utils/moderation';
import { isClosed } from '../services/closedAccounts';
import { lockKey, type Tx } from '../services/paymentLedger';
import crypto from 'crypto';

export const viralRouter = Router();
hideClosed(viralRouter, { streamId: 'stream' });

const REFERRER_BONUS = 50;
const NEW_USER_BONUS = 25;
const DAY_MS = 24 * 60 * 60 * 1000;
const NEW_ACCOUNT_MS = 7 * DAY_MS;
const MAX_REWARDED_REFERRALS = 20;
const CAP_WINDOW_MS = 30 * DAY_MS;
// Each join gets its own Referral row under this code, so a link can be shared
// with many friends. These codes are records, not invites.
const JOINED_PREFIX = 'joined_';

// Generate short referral code
function generateCode(): string {
  return crypto.randomBytes(4).toString('hex');
}

/** Invites this person was paid for within the cap window. */
const recentRewards = (client: Tx, referrerId: string) =>
  client.threadReward.count({
    where: {
      userId: referrerId,
      rewardKey: { startsWith: 'referral:referrer:' },
      createdAt: { gte: new Date(Date.now() - CAP_WINDOW_MS) },
    },
  });

// POST /api/viral/referral — Get a referral link
viralRouter.post('/referral', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { streamId } = z.object({ streamId: z.string().max(64).optional() }).parse(req.body);
    const referrerId = req.user!.userId;

    // One link works for any number of friends, so opening the share sheet
    // again hands back the same one.
    const referral =
      (await prisma.referral.findFirst({
        where: {
          referrerId,
          streamId: streamId || null,
          referredId: null,
          NOT: { code: { startsWith: JOINED_PREFIX } },
        },
        orderBy: { createdAt: 'desc' },
      })) ??
      (await prisma.referral.create({
        data: { referrerId, code: generateCode(), streamId: streamId || null },
      }));

    res.json({
      code: referral.code,
      // False once this month's rewards are used up: the invite still works.
      canEarn: (await recentRewards(prisma, referrerId)) < MAX_REWARDED_REFERRALS,
      link: `${process.env.CLIENT_URL || 'https://bewithme.live'}/invite/${referral.code}`,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/viral/referral/:code — Track a referral click
viralRouter.get('/referral/:code', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const referral = await prisma.referral.findUnique({
      where: { code: req.params.code },
    });

    if (!referral || (await isClosed(referral.referrerId))) {
      return res.status(404).json({ error: 'Referral not found' });
    }

    // Increment click count
    await prisma.referral.update({
      where: { id: referral.id },
      data: { clicks: { increment: 1 } },
    });

    // Track event
    await prisma.feedEvent.create({
      data: {
        userId: referral.referrerId,
        creatorId: referral.referrerId,
        event: 'share_click',
        meta: { code: referral.code, streamId: referral.streamId },
      },
    }).catch(() => {}); // Non-critical

    res.json({
      referrerId: referral.referrerId,
      streamId: referral.streamId,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/viral/referral/:code/claim — Claim a referral (new user joined)
viralRouter.post('/referral/:code/claim', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { code } = req.params;
    const userId = req.user!.userId;
    const [referral, user] = await Promise.all([
      code.startsWith(JOINED_PREFIX) ? null : prisma.referral.findUnique({ where: { code } }),
      prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }),
    ]);

    if (!referral || !user || (await isClosed(referral.referrerId))) return res.status(404).json({ error: 'Referral not found' });
    const { referrerId } = referral;
    if (referrerId === userId) return res.status(400).json({ error: 'Cannot claim own referral' });

    // The reward is for bringing someone new: the account must be younger than
    // the invite, and claim it in its first week.
    if (user.createdAt < referral.createdAt || Date.now() - user.createdAt.getTime() > NEW_ACCOUNT_MS) {
      return res.json({ rewarded: false, reason: 'not_new_account' });
    }

    const outcome = await prisma.$transaction(async (tx) => {
      await lockKey(tx, `referral:${referrerId}`);
      if (!(await tx.user.findUnique({ where: { id: referrerId }, select: { id: true } }))) return 'not_found';
      if (await tx.referral.findFirst({ where: { referredId: userId }, select: { id: true } })) return 'already';

      const rewarded = (await recentRewards(tx, referrerId)) < MAX_REWARDED_REFERRALS;

      // The unique key is what makes this once per person, whichever invites
      // they open. Past the cap the join is still recorded, without coins.
      const { count } = await tx.threadReward.createMany({
        data: [{ userId, rewardKey: 'referral:joined', threads: rewarded ? NEW_USER_BONUS : 0 }],
        skipDuplicates: true,
      });
      if (count === 0) return 'already';
      await tx.referral.create({
        data: {
          referrerId,
          referredId: userId,
          code: `${JOINED_PREFIX}${userId}`,
          streamId: referral.streamId,
          rewardGiven: rewarded,
        },
      });
      if (!rewarded) return 'capped';

      await tx.threadReward.create({
        data: { userId: referrerId, rewardKey: `referral:referrer:${userId}`, threads: REFERRER_BONUS },
      });
      await tx.user.update({ where: { id: referrerId }, data: { threadBalance: { increment: REFERRER_BONUS } } });
      await tx.user.update({ where: { id: userId }, data: { threadBalance: { increment: NEW_USER_BONUS } } });
      return 'rewarded';
    });

    if (outcome === 'not_found') return res.status(404).json({ error: 'Referral not found' });
    if (outcome === 'already') return res.json({ already_claimed: true });

    // Track events
    await Promise.all([
      prisma.feedEvent.create({
        data: { userId: referrerId, creatorId: referrerId, event: 'invite_sent' },
      }),
      prisma.feedEvent.create({
        data: { userId, creatorId: referrerId, event: 'stream_join', meta: { via: 'referral' } },
      }),
    ]).catch(() => {});

    if (outcome === 'capped') return res.json({ rewarded: false, reason: 'referrer_limit' });
    res.json({ rewarded: true, referrerBonus: REFERRER_BONUS, newUserBonus: NEW_USER_BONUS });
  } catch (err) {
    next(err);
  }
});

// GET /api/viral/stats — Get user's referral stats
viralRouter.get('/stats', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const referrals = await prisma.referral.findMany({
      where: { referrerId: req.user!.userId },
      select: { code: true, clicks: true, referredId: true, rewardGiven: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const totalClicks = referrals.reduce((sum, r) => sum + r.clicks, 0);
    const totalJoins = referrals.filter(r => r.referredId).length;
    const totalRewards = referrals.filter(r => r.rewardGiven).length * REFERRER_BONUS;

    res.json({
      referrals,
      summary: { totalClicks, totalJoins, totalRewards },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/viral/leaderboard — Gift leaderboard for a stream. `total` is the
// room's score for everyone; who sent it is for signed-in viewers, and leaves
// out hidden accounts and anyone blocked either way.
viralRouter.get('/leaderboard/:streamId', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Ranked by SCORE = Σ threads × scoreMultiplier, so Double Impact Hour
    // shows up exactly where fans compete. `threads`/`totalThreads` stay the
    // payout-true number. groupBy can't multiply two columns, so the rows are
    // folded in memory (one stream's gifts, indexed by streamId).
    const giftRows = await prisma.gift.findMany({
      where: { streamId: req.params.streamId },
      select: { senderId: true, threads: true, scoreMultiplier: true },
    });
    const totals = new Map<string, { threads: number; score: number; count: number }>();
    for (const g of giftRows) {
      const row = totals.get(g.senderId) || { threads: 0, score: 0, count: 0 };
      row.threads += g.threads;
      row.score += g.threads * (g.scoreMultiplier || 1);
      row.count += 1;
      totals.set(g.senderId, row);
    }
    const total = [...totals.values()].reduce((n, t) => n + t.score, 0);
    const blocked = await getBlockedUserIds(req.user?.userId);
    const gifts = [...totals.entries()]
      .map(([senderId, row]) => ({ senderId, ...row }))
      .filter((g) => req.user && !blocked.has(g.senderId))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);

    // Get user details — hidden accounts never appear on a public board.
    const userIds = gifts.map(g => g.senderId);
    const users = await prisma.user.findMany({
      where: { id: { in: userIds }, hiddenFromPublic: false },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const userMap = new Map(users.map(u => [u.id, u]));

    const leaderboard = gifts
      .filter(g => userMap.has(g.senderId))
      .map((g, i) => ({
        rank: i + 1,
        user: userMap.get(g.senderId) || { username: 'unknown', displayName: 'Unknown' },
        totalThreads: g.threads,
        threads: g.threads,
        score: g.score,
        giftCount: g.count,
      }));

    res.json({ leaderboard, total });
  } catch (err) {
    next(err);
  }
});
