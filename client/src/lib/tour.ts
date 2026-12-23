import { getStoredUser } from '@/utils/authUser';

/** The 40-second tour, posted by @bewithme. It opens Home for people who are new. */
export const TOUR_ID = 'cmy0jcqte000010rktyfz9fa8';
const SEEN = 'bwm:tour-seen';
const NEW_FOR = 7 * 24 * 60 * 60 * 1000;

/** Account ids start with the moment they were made. Null when this one does not say. */
export function joinedAt(id: string | null | undefined): number | null {
  if (!id || !/^c[a-z0-9]{24}$/.test(id)) return null;
  return parseInt(id.slice(1, 9), 36);
}

/** Signed out, or joined within the last week and has not watched it here yet. */
export function wantsTour(now = Date.now()): boolean {
  try {
    if (!localStorage.getItem('token')) return true;
    const age = now - (joinedAt(getStoredUser()?.id) ?? 0);
    return age > -NEW_FOR && age < NEW_FOR && localStorage.getItem(SEEN) !== getStoredUser()!.id;
  } catch {
    return false;
  }
}

/** A member who has watched it gets the ordinary Home next time. */
export function tourWatched() {
  try {
    const id = localStorage.getItem('token') && getStoredUser()?.id;
    if (id) localStorage.setItem(SEEN, id);
  } catch {}
}

/** The same list with the tour moved to the front. */
export function tourFirst<T extends { id: string }>(items: T[], tour: T | null | undefined): T[] {
  return tour ? [tour, ...items.filter((i) => i.id !== tour.id)] : items;
}
