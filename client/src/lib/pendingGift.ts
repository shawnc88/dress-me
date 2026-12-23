/**
 * The gift a fan picked before they had the coins for it. Kept in this tab, so it survives the trip to
 * Stripe or a reload.
 *
 * `armed` means "send it as soon as the coins are here". Being armed is not enough to send: `paid` must be
 * set too, and only the purchase it was armed for can set that. So a cancelled or abandoned payment, or
 * coins bought for something else, never sends anything.
 */
const KEY = 'bwm:pending-gift';
const TTL_MS = 10 * 60 * 1000;

export interface PendingGift {
  streamId: string;
  giftType: string;
  quantity: number;
  at: number;
  /** True only when the fan tapped "Add N and send". A bare 402 parks the selection and never arms it. */
  armed: boolean;
  /** The Stripe checkout it waits for. */
  checkout?: string;
  paid?: boolean;
}

export function readPending(): PendingGift | null {
  if (typeof window === 'undefined') return null;
  try {
    const p = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as PendingGift | null;
    if (!p) return null;
    if (!p.giftType || Date.now() - p.at > TTL_MS) { sessionStorage.removeItem(KEY); return null; }
    return p;
  } catch { return null; }
}

export function writePending(p: PendingGift | null) {
  if (typeof window === 'undefined') return;
  try {
    if (p) sessionStorage.setItem(KEY, JSON.stringify(p));
    else sessionStorage.removeItem(KEY);
  } catch { /* private mode */ }
}

/** The fan changed their mind: coins that arrive later must not send anything by themselves. */
export const dropPending = () => writePending(null);

/** Keep what they picked, but sending it is up to them again. */
export function disarmPending() {
  const p = readPending();
  if (p?.armed) writePending({ streamId: p.streamId, giftType: p.giftType, quantity: p.quantity, at: p.at, armed: false });
}

/** The fan is leaving for this checkout. Only its success may send the gift. */
export function bindPending(checkout: string) {
  const p = readPending();
  if (p?.armed) writePending({ ...p, checkout, paid: false });
}

/** The purchase went through. A checkout that is not the one the gift waits for changes nothing. */
export function payPending(checkout?: string | null) {
  const p = readPending();
  if (p?.armed && (checkout === undefined || (!!checkout && p.checkout === checkout))) writePending({ ...p, paid: true });
}

/**
 * Is a paid gift waiting for this room? The room page asks on mount, so a fan coming back from a payment
 * lands with the tray open and their gift going out.
 */
export function hasArmedGift(streamId: string): boolean {
  const p = readPending();
  return !!p && p.streamId === streamId && p.armed && !!p.paid;
}
