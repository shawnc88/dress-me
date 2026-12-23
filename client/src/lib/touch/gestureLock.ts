/** One active gesture in the whole app. */
let owner: object | null = null;
export function acquire(who: object): boolean {
  if (owner && owner !== who) return false;
  owner = who;
  return true;
}
export function release(who: object) { if (owner === who) owner = null; }
export const isLocked = () => owner !== null;
