import { GIFTS } from '../liveEffects/catalog';
import type { GiftCount } from './pieces';

/** How many of each gift have been tapped in. */
export type Tally = Record<string, number>;
/** Far above what anyone has been sent, so real gifts always go in whole. */
export const MAX_EACH = 9_999_999;
export const clampCount = (n: number) => (Number.isFinite(n) ? Math.min(MAX_EACH, Math.max(0, Math.trunc(n))) : 0);

/** Zero takes the gift out of the list. */
export function setCount(t: Tally, id: string, n: number): Tally {
  const { [id]: _was, ...rest } = t;
  const count = clampCount(n);
  return count ? { ...rest, [id]: count } : rest;
}

/** Threads from the app's one price list. Dollars from the server's rate, rounded once, on the total. */
export function addUp(t: Tally, payoutRate?: number | null) {
  const threads = GIFTS.reduce((n, g) => n + clampCount(t[g.id] ?? 0) * g.cost, 0);
  if (!payoutRate || payoutRate <= 0) return { threads, usd: null };
  const cents = Math.round((threads * 100) / payoutRate);
  const usd = threads > 0 && cents === 0 ? 'Under 1 cent' : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return { threads, usd };
}

/** Real gifts into the calculator. Kinds the app no longer sells have no price, so they are left out and counted. */
export function fromGifts(gifts: GiftCount[]): { tally: Tally; older: number } {
  const known = new Set(GIFTS.map((g) => g.id));
  return {
    tally: gifts.reduce<Tally>((t, g) => (known.has(g.type) ? setCount(t, g.type, g.count) : t), {}),
    older: gifts.reduce((n, g) => (known.has(g.type) ? n : n + g.count), 0),
  };
}
