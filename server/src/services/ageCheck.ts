import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { ADULT_AGE, ageOn, todayIn } from '../utils/age';

// The one rule about age:
//   adult      no limits
//   under_18   never on air or on camera, and no gifts
//   not_given  asked before the next live or time on camera; all else as before
//
// Worked out from the date each time, so nobody stays shut out past their
// eighteenth birthday. Only the status ever leaves this file.

export type AgeStatus = 'not_given' | 'adult' | 'under_18';
type Db = Pick<typeof prisma, 'ageCheck'>;

export const SUPPORT_EMAIL = 'support@bewithme.live';

export async function ageStatuses(userIds: string[], db: Db = prisma, now = new Date()): Promise<Map<string, AgeStatus>> {
  const rows = await db.ageCheck.findMany({
    where: { userId: { in: userIds } },
    select: { userId: true, birthDate: true, timeZone: true },
  });
  const given = new Map(rows.map((r) => {
    const birth = { year: r.birthDate.getUTCFullYear(), month: r.birthDate.getUTCMonth() + 1, day: r.birthDate.getUTCDate() };
    return [r.userId, ageOn(birth, todayIn(r.timeZone, now)) >= ADULT_AGE ? 'adult' : 'under_18'] as const;
  }));
  return new Map(userIds.map((id) => [id, given.get(id) ?? 'not_given']));
}

export async function ageStatus(userId: string, db: Db = prisma): Promise<AgeStatus> {
  return (await ageStatuses([userId], db)).get(userId)!;
}

/** False only when they said they are under 18. */
export async function mayGetGifts(userId: string, db: Db = prisma): Promise<boolean> {
  return (await ageStatus(userId, db)) !== 'under_18';
}

/**
 * Throws unless this person may be on air. `already` = they are on air now: a
 * missing birth date does not cut them off, a birth date under 18 does. Say it
 * to the person themselves only. An older app shows the message as it is.
 */
export async function assertMayBeOnAir(
  userId: string,
  { already = false, db = prisma as Db, where = 'live' as 'live' | 'on camera' } = {},
): Promise<void> {
  const status = await ageStatus(userId, db);
  if (status === 'adult' || (status === 'not_given' && already)) return;
  if (status === 'not_given') {
    throw new AppError(403, `Before you go ${where}, we need your birth date. Close the app, open it again, then try again.`)
      .withCode('BIRTH_DATE_NEEDED');
  }
  throw new AppError(403, `You need to be 18 or over to go ${where}. If your birth date is wrong, write to ${SUPPORT_EMAIL}.`)
    .withCode('UNDER_18');
}
