/**
 * Money display helpers — the ONE place Threads become dollars on the client.
 *
 * Two rules, never blended (server/src/utils/revenue.ts):
 *   - creatorUsd: what a creator RECEIVES — 210 Threads = $1, no fee at gift time.
 *   - approxFanUsd: what a FAN roughly PAYS — priced at the $9.99 / 1,200 pack
 *     ($0.0083 per Thread). Fan-facing tiles use this; creator surfaces use creatorUsd.
 */
export const CREATOR_PAYOUT_RATE = 210; // threads per $1 (mirror of server)
/** Days a gift waits before it can be withdrawn (mirror of server LIVE_HOLD_DAYS / OFFLIVE_HOLD_DAYS). */
export const GIFT_HOLD_DAYS = 14;
export const FAN_PACK_RATE_USD_PER_THREAD = 9.99 / 1200;

export function threadsToCreatorCents(threads: number): number {
  return Math.round((threads * 100) / CREATOR_PAYOUT_RATE);
}

/** "$1,240.00": every dollar figure on a creator's own screens. */
export const dollars = (n: number | string): string =>
  `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "$2.38" — what the creator receives for `threads`. */
export function creatorUsd(threads: number): string {
  return dollars(threadsToCreatorCents(threads) / 100);
}

/** "≈$4.16" (or "≈1¢" below a dollar) — what a fan roughly pays for `threads`. */
export function approxFanUsd(threads: number): string {
  const usd = threads * FAN_PACK_RATE_USD_PER_THREAD;
  if (usd < 1) {
    const cents = Math.max(1, Math.round(usd * 100));
    return `≈${cents}¢`;
  }
  return `≈$${usd.toFixed(2)}`;
}
