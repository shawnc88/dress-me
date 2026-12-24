import { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { prisma } from '../utils/prisma';
import { CREATOR_PAYOUT_RATE, threadsToCents } from '../utils/revenue';
import { MAX_WORDS, helperAiOn, understand } from '../services/helper/understand';

/**
 * The studio helper's server half. It only answers questions. Booking a show
 * and going live go through their own routes, which decide for themselves.
 */
export const helperRouter = Router();

helperRouter.use(authenticate, requireRole('CREATOR', 'ADMIN'));
helperRouter.use(rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as Request).user!.userId,
  message: { error: { message: 'That was a lot at once. Try again in a minute.' } },
}));

/** The caller's own creator page, or a refusal. A token can outlive its account. */
async function me(req: Request): Promise<string> {
  const creator = await prisma.creatorProfile.findUnique({ where: { userId: req.user!.userId }, select: { id: true, user: { select: { deletedAt: true } } } });
  if (!creator || creator.user.deletedAt) throw new AppError(403, 'Creator profile required');
  return creator.id;
}

// GET /api/helper: whether the second reader is on, so the phone never sends words nobody will read.
helperRouter.get('/', (_req, res) => { res.set('Cache-Control', 'no-store').json({ smart: helperAiOn() }); });

const DAY = 86_400_000;
const rangeSchema = z.object({ from: z.string().datetime(), to: z.string().datetime() });

// GET /api/helper/earned?from=&to=: the caller's gifts between two moments, and
// how much of that is still on hold. The same sum and rate as the studio.
helperRouter.get('/earned', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const range = rangeSchema.safeParse(req.query);
    if (!range.success) throw new AppError(400, 'Pick a start and an end.');
    const from = new Date(range.data.from), to = new Date(range.data.to);
    if (!(from < to) || to.getTime() - from.getTime() > 400 * DAY) throw new AppError(400, 'Pick a start and an end no more than a year apart.');
    const creatorId = await me(req);
    const where = { creatorId, createdAt: { gte: from, lt: to } };
    // Both sums from one moment, so the part on hold always belongs to the whole.
    const [all, held] = await prisma.$transaction([
      prisma.gift.aggregate({ where, _sum: { threads: true } }),
      prisma.gift.aggregate({ where: { ...where, holdUntil: { gt: new Date() } }, _sum: { threads: true } }),
    ], { isolationLevel: 'RepeatableRead' });
    const threads = all._sum.threads ?? 0, heldThreads = held._sum.threads ?? 0;
    res.set('Cache-Control', 'private, no-store').json({
      threads, heldThreads, cents: threadsToCents(threads), heldCents: threadsToCents(heldThreads), payoutRate: CREATOR_PAYOUT_RATE,
    });
  } catch (err) {
    next(err);
  }
});

const readSchema = z.object({
  words: z.string().trim().min(1).max(MAX_WORDS),
  now: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    weekday: z.enum(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']),
  }),
});

// POST /api/helper/read: what the built-in reader was not sure about. Answers
// with one of a few requests or with nothing; it never does anything.
helperRouter.post('/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = readSchema.safeParse(req.body);
    // Not the validator's own message: what was said stays out of errors.
    if (!body.success) throw new AppError(400, 'Say it in a sentence or two.');
    await me(req);
    res.set('Cache-Control', 'no-store').json({ understood: await understand(req.user!.userId, body.data.words, body.data.now) });
  } catch (err) {
    next(err);
  }
});
