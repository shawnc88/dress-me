/** Which screen a refusal from the server calls for: asking for the birth date, or the under-18 one. */
export type AgeStep = 'ask' | 'under';

export function ageStepFor(code: unknown): AgeStep | null {
  return code === 'BIRTH_DATE_NEEDED' ? 'ask' : code === 'UNDER_18' ? 'under' : null;
}

/** What the server says about someone. The date itself never comes back. */
export type AgeStatus = 'not_given' | 'adult' | 'under_18';

export function ageStepForStatus(status: AgeStatus): AgeStep | null {
  return status === 'not_given' ? 'ask' : status === 'under_18' ? 'under' : null;
}

export interface BirthDate { year: number; month: number; day: number }

/** Too young to sign up. */
export const ADULT_AGE = 18;

/** Whole years old today. */
export function ageOf({ year, month, day }: BirthDate, today = new Date()): number {
  const m = today.getMonth() + 1;
  return today.getFullYear() - year - (m > month || (m === month && today.getDate() >= day) ? 0 : 1);
}

/** Far more likely a slip of the finger than the truth. The server has the same rule. */
export const isLikelySlip = (age: number) => age < 13 || age > 110;

/** The date as the server wants it, once they have said it is right. `closes` = and that it closes their account. */
export const birthDateBody = (date: BirthDate, closes = false) => ({
  ...date, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, sure: true, ...(closes ? { closes } : {}),
});

const TOLD = 'bwm:under-18';
const DAY = 24 * 60 * 60 * 1000;

/** They said they are under 18 while signing up. Kept on this device only, for a day, without the date. */
export function rememberUnder18(now = Date.now()) {
  try { localStorage.setItem(TOLD, String(now)); } catch {}
}
export function saidUnder18(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(TOLD));
    return at > 0 && Math.abs(now - at) < DAY;
  } catch {
    return false;
  }
}

const ASKED = 'bwm:birthday-asked:';
const askedNow = new Set<string>(); // for a device that won't save it

/** Answered, or put off: opening the app does not raise it again for this account. */
export function birthdayAsked(userId: string) {
  askedNow.add(userId);
  try { localStorage.setItem(ASKED + userId, '1'); } catch {}
}
/** True when nothing can be remembered either: better never than every time. */
export function wasBirthdayAsked(userId: string): boolean {
  if (askedNow.has(userId)) return true;
  try { return !!localStorage.getItem(ASKED + userId); } catch { return true; }
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** What was typed, as a date or as what is wrong with it. The server has the last word. */
export function readBirthDate(month: string, day: string, year: string, today = new Date()): { date: BirthDate } | { problem: string } {
  if (!month || !day.trim() || !year.trim()) return { problem: 'Fill in the month, day and year.' };
  const [y, m, d] = [year, month, day].map((v) => (/^\d+$/.test(v.trim()) ? Number(v) : NaN));
  if (!(y >= 1000)) return { problem: 'Type the year with all four numbers.' };
  const at = new Date(y, m - 1, d);
  if (at.getFullYear() !== y || at.getMonth() !== m - 1 || at.getDate() !== d) return { problem: "That day doesn't exist. Check the month and day." };
  if (at > today || today.getFullYear() - y > 121) return { problem: "That date doesn't look right. Check the year." };
  return { date: { year: y, month: m, day: d } };
}
