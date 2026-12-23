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
