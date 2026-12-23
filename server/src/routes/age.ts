import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { ageStatus } from '../services/ageCheck';
import { giveBirthDate } from '../services/birthDate';

export const ageRouter = Router();

const dateSchema = z.object({
  year: z.number().int(), month: z.number().int(), day: z.number().int(),
  timeZone: z.string().max(64).optional(),
});

/** A birth date from a request, or a refusal that does not repeat it. */
export function readBirthDate(body: unknown) {
  const parsed = dateSchema.safeParse(body);
  if (!parsed.success) throw new AppError(400, 'Fill in the month, day and year.').withCode('BIRTH_DATE_INVALID');
  return parsed.data;
}

// GET /api/age — whether I have answered. The status only, never the date.
ageRouter.get('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.set('Cache-Control', 'no-store').json({ status: await ageStatus(req.user!.userId) });
  } catch (err) {
    next(err);
  }
});

// POST /api/age — my birth date, once. Answers with the status, never the date.
ageRouter.post('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { timeZone, ...date } = readBirthDate(req.body);
    res.set('Cache-Control', 'no-store').json({ status: await giveBirthDate(req.user!.userId, date, timeZone) });
  } catch (err) {
    next(err);
  }
});
