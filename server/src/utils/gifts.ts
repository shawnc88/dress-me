// ─── The gift catalog — one source of truth ──────────────────────────────
//
// These constants used to live inside routes/threads.ts, which made them
// unreachable from the club-pool engine (services/pools.ts needs the same
// ladder to convert a short pool into "the largest gift we can afford", and
// the same Plus gate to let a Halo pool open). A route module is the wrong
// home for money constants, so they live here and threads.ts imports them.
// Values are unchanged.

/**
 * Canonical thread cost per gift type. Server-authoritative — client-submitted
 * thread amounts on `/gift` are IGNORED. Must stay in sync with the UI gift
 * catalog (see client/src/components/video/GiftPanel.tsx).
 *
 * DO NOT trust the client here — a malicious user could otherwise send any
 * gift type for 1 thread and break revenue integrity.
 */
export const GIFT_PRICE_BY_TYPE: Record<string, number> = {
  heart: 1,
  rose: 10,
  outfit: 50,
  spotlight: 200,
  fireworks: 300, // the "statement without $5" rung — 200→500 was too big a jump
  crown: 500,
  halo: 750,      // Plus-exclusive; closes the 500→1000 cliff
  diamond: 1000,
};

/**
 * Entitlement-gated gifts. The gift route only ever rejected UNKNOWN types,
 * so adding `halo: 750` without this list would make the Plus-exclusive gift
 * sendable by anyone with the Threads. Server-side check, never the client's.
 */
export const PLUS_ONLY_GIFTS = ['halo'];

/** Multi-send steps. Anything else is a client bug or an attack. */
export const GIFT_QUANTITIES = [1, 10, 99] as const;

/** Where a gift was sent from. 'live' is the only one that needs a LIVE stream. */
export const GIFT_SURFACES = ['live', 'profile', 'reel', 'dm', 'replay'] as const;
export type GiftSurface = (typeof GIFT_SURFACES)[number];

/**
 * The most expensive gift that `threads` can buy, or null below the cheapest.
 * Used by a pool's "send what we raise" conversion.
 */
export function largestGiftWithin(threads: number): { giftType: string; threads: number } | null {
  let best: { giftType: string; threads: number } | null = null;
  for (const [giftType, price] of Object.entries(GIFT_PRICE_BY_TYPE)) {
    if (price <= threads && (!best || price > best.threads)) best = { giftType, threads: price };
  }
  return best;
}
