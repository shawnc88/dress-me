import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, optionalAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import {
  POOL_GIFT_TYPES,
  POOL_MIN_CHIP,
  POOL_WINDOW_MS,
  PoolError,
  chipIn,
  closePool,
  getActivePool,
  openPool,
  poolTarget,
} from '../services/pools';

export const poolRouter = Router();

// ─── Club pools ("send as club") ─────────────────────────────────────────
// All the money and all the rules live in services/pools.ts; this file is
// only the HTTP shape. PoolError carries the machine code the clients branch
// on (CLUB_REQUIRED, PLUS_REQUIRED, POOL_COOLDOWN, INSUFFICIENT_THREADS…).

function toAppError(err: unknown): unknown {
  if (err instanceof PoolError) {
    return new AppError(err.statusCode, err.message).withCode(err.code, err.details);
  }
  return err;
}

// GET /api/pools/config — the ladder + the rules, so the client never
// hard-codes a price or a window length.
poolRouter.get('/config', (_req: Request, res: Response) => {
  res.json({
    minChip: POOL_MIN_CHIP,
    windowMs: POOL_WINDOW_MS,
    targets: POOL_GIFT_TYPES.map((giftType) => ({ giftType, target: poolTarget(giftType) })),
  });
});

// GET /api/pools/active?streamId=
poolRouter.get('/active', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const streamId = String(req.query.streamId || '').trim();
    if (!streamId) throw new AppError(400, 'streamId required');
    res.json({ pool: await getActivePool(streamId) });
  } catch (err) {
    next(toAppError(err));
  }
});

// POST /api/pools — open one (club member, LIVE room, crown/halo/diamond)
poolRouter.post('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        streamId: z.string(),
        giftType: z.enum(POOL_GIFT_TYPES),
        sendPartial: z.boolean().optional(),
      })
      .parse(req.body ?? {});

    const pool = await openPool({
      openerId: req.user!.userId,
      streamId: body.streamId,
      giftType: body.giftType,
      sendPartial: body.sendPartial,
    });
    res.status(201).json({ pool });
  } catch (err) {
    next(toAppError(err));
  }
});

// POST /api/pools/:id/chip — min 10, server clamps to what's remaining
poolRouter.post('/:id/chip', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { threads } = z
      .object({ threads: z.number().int().min(1).max(100_000) })
      .parse(req.body ?? {});
    const result = await chipIn(req.params.id, req.user!.userId, threads);
    res.json({
      success: true,
      pool: result.pool,
      balance: result.balance,
      contributed: result.contributed,
      fired: result.fired,
    });
  } catch (err) {
    next(toAppError(err));
  }
});

// POST /api/pools/:id/close — creator or opener; full refund, no cooldown
poolRouter.post('/:id/close', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = await closePool(req.params.id, req.user!.userId, req.user!.role);
    res.json({ ok: true, pool });
  } catch (err) {
    next(toAppError(err));
  }
});
