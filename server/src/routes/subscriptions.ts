import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../utils/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { PLUS_DROP_THREADS, PLUS_PRICE_CENTS, PLUS_SALES_ENABLED, PLUS_YEARLY_CENTS } from '../services/plus';

export const subscriptionRouter = Router();

// The platform Subscription table was repurposed into Be With Me Plus.
// BASIC/PREMIUM/ELITE are retired from sale (their enum values stay so
// historical/dev rows still resolve) — Plus is the only tier we sell, and it
// is sold through /api/plus/checkout, never here.
const TIER_PRICES = {
  PLUS: { monthly: PLUS_PRICE_CENTS, yearly: PLUS_YEARLY_CENTS },
} as const;

// Get current subscription
subscriptionRouter.get(
  '/current',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subscription = await prisma.subscription.findUnique({
        where: { userId: req.user!.userId },
      });
      res.json({ subscription, tiers: TIER_PRICES });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/subscriptions/subscribe — RETIRED.
// This endpoint's only write path was a dev-mode self-grant, which becomes a
// free-entitlement hole the moment Plus gates real value (Halo, the 500-Thread
// drop, replays). Plus is sold through POST /api/plus/checkout (Stripe) or
// POST /api/plus/prepare-iap (Apple) — both of which require real money.
subscriptionRouter.post(
  '/subscribe',
  authenticate,
  async (_req: Request, _res: Response, next: NextFunction) => {
    next(new AppError(410, 'Use /api/plus/checkout to join Be With Me Plus.'));
  }
);

// POST /api/subscriptions/cancel — RETIRED.
// It set cancelAtPeriodEnd WITHOUT telling Stripe, which on the Plus table
// would silently keep billing a member whose UI says "canceled".
// /api/plus/cancel does both sides.
subscriptionRouter.post(
  '/cancel',
  authenticate,
  async (_req: Request, _res: Response, next: NextFunction) => {
    next(new AppError(410, 'Use /api/plus/cancel to manage Be With Me Plus.'));
  }
);

// Get available tiers — Plus only.
subscriptionRouter.get('/tiers', (_req: Request, res: Response) => {
  res.json({
    salesEnabled: PLUS_SALES_ENABLED,
    tiers: [
      {
        id: 'PLUS',
        name: 'Be With Me Plus',
        price: TIER_PRICES.PLUS,
        dropThreads: PLUS_DROP_THREADS,
        features: [
          `${PLUS_DROP_THREADS} Threads every month`,
          'The gold Plus badge and entrance',
          'Halo \u2014 the Plus-only gift',
          'Double Impact Hour with your creators',
          'Pin one message a day',
          'Replays from the last 14 days',
        ],
      },
    ],
  });
});
