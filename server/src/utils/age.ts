// Age in whole calendar days, never in milliseconds: a birthday is a date on
// the wall where the person is, not a moment.

export interface CalendarDate { year: number; month: number; day: number }

export const ADULT_AGE = 18;
const MAX_AGE = 120;
/** Outside these ages a date is far more likely a slip of the finger than the truth. */
const LIKELY_AGES = { from: 13, to: 110 };
const DEFAULT_ZONE = 'America/New_York';

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Today's date where this person is. */
export function todayIn(timeZone?: string | null, now = new Date()): CalendarDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: isTimeZone(timeZone) ? timeZone : DEFAULT_ZONE,
    calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(now);
  const read = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { year: read('year'), month: read('month'), day: read('day') };
}

/** Whole years old on `today`. Someone born on Feb 29 turns a year older on Mar 1 in ordinary years. */
export function ageOn(birth: CalendarDate, today: CalendarDate): number {
  const hadBirthday = today.month > birth.month || (today.month === birth.month && today.day >= birth.day);
  return today.year - birth.year - (hadBirthday ? 0 : 1);
}

export const isLikelySlip = (age: number) => age < LIKELY_AGES.from || age > LIKELY_AGES.to;

/** False for a day that never was, one still to come, or one over 120 years ago. */
export function isPossibleBirthDate({ year, month, day }: CalendarDate, today: CalendarDate): boolean {
  if (![year, month, day].every(Number.isInteger) || year < 1000 || year > 9999) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return false;
  const age = ageOn({ year, month, day }, today);
  return age >= 0 && age <= MAX_AGE;
}
