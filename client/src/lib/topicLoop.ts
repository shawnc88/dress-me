/** How the Search topics go round. Pure numbers, so they can be tested. */

/** Pixels a second: moving at a glance, slow enough to read and tap. */
export const DRIFT = 26;
/** How long the row rests after a finger lets go. */
export const REST_MS = 2500;

/** Keep a position inside one lap, whichever way it is going. */
export function wrap(at: number, lap: number): number {
  return lap > 0 ? ((at % lap) + lap) % lap : 0;
}

/** A flick slows down the same way at any frame rate. Pixels per millisecond. */
export function coast(speed: number, dt: number): number {
  return speed * Math.exp(-dt / 325);
}

/** Where the row should sit so a focused topic is fully in view. */
export function reveal(at: number, left: number, width: number, seen: number): number {
  if (left < at) return left;
  if (left + width > at + seen) return left + width - seen;
  return at;
}
