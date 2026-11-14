/**
 * Gifting Plus on iOS — one consumable, and the code the buyer hands over.
 *
 * Apple has no gift-subscription API (StoreKit gifting covers apps, not
 * auto-renewable IAPs), so gifting Plus inside the app is the consumable
 * `bwm_plus_gift_1m`, verified on the SAME route the Threads packs use
 * (`POST /api/threads/apple-iap`). The server turns that verified receipt into
 * a PlusGrant and answers with its `claimCode`.
 *
 * Apple tells the server nothing about a recipient, so an iOS gift has none:
 * the buyer gets the code and shares it. That is why the iOS composer hides the
 * recipient picker and the card — there is nowhere for either to travel — and
 * shows the code afterwards instead. No web link, no "cheaper on the web", no
 * greyed 3/12 cards (Guidelines 3.1.1 / 3.1.3).
 *
 * Sponsoring a seat needs a creator AND a recipient, which a consumable can't
 * carry, so the server answers 501 SEAT_GIFT_WEB_ONLY — the Seat tab simply
 * doesn't exist on iOS.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';

export const PLUS_GIFT_PRODUCT_ID = 'bwm_plus_gift_1m';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface StoreKitProduct {
  id: string;
  displayName: string;
  displayPrice: string;
  price: number;
  type: string;
}

interface StoreKitTransaction {
  transactionId: string;
  productId: string;
  signedTransactionInfo?: string;
}

interface StoreKitBridge {
  getProducts(options: { productIds: string[] }): Promise<{ products: StoreKitProduct[] }>;
  purchase(options: { productId: string; appAccountToken?: string }): Promise<{
    status: 'success' | 'cancelled' | 'pending' | 'unknown';
    transaction?: StoreKitTransaction;
  }>;
}

// Registered at runtime for the same reason services/iap.ts does it: a
// module-load platform check gets baked in as `null` during SSR.
const StoreKit: StoreKitBridge | null =
  typeof window === 'undefined' ? null : registerPlugin<StoreKitBridge>('StoreKit');

/** Inside the native iOS shell, with a StoreKit bridge to talk to. */
export function isGiftIapPlatform(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Capacitor.getPlatform() === 'ios' && StoreKit !== null;
  } catch {
    return false;
  }
}

let loaded: StoreKitProduct[] | null = null;

/** The StoreKit product, when Apple has one. Null before ASC approves it. */
export async function loadGiftProduct(
  productId: string = PLUS_GIFT_PRODUCT_ID,
): Promise<StoreKitProduct | null> {
  if (!isGiftIapPlatform() || !StoreKit) return null;
  if (!loaded) {
    try {
      const res = await StoreKit.getProducts({ productIds: [PLUS_GIFT_PRODUCT_ID] });
      loaded = res.products || [];
    } catch {
      loaded = [];
    }
  }
  return loaded.find((p) => p.id === productId) || null;
}

export type GiftIapState =
  /** Not iOS — use the web/Android Stripe checkout. */
  | { kind: 'web' }
  /** iOS, but App Store Connect hasn't approved the product yet. */
  | { kind: 'soon' }
  /** iOS and really purchasable, at Apple's own price string. */
  | { kind: 'ready'; displayPrice: string };

/** What the CTA is allowed to say on this device. */
export async function giftIapState(): Promise<GiftIapState> {
  if (!isGiftIapPlatform()) return { kind: 'web' };
  const product = await loadGiftProduct();
  // Never show a price Apple can't charge (3.1.1): no product, no purchase.
  return product ? { kind: 'ready', displayPrice: product.displayPrice } : { kind: 'soon' };
}

function uuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** What the buyer walks away with: a code, and when it stops working. */
export interface PlusGiftGrant {
  claimCode: string;
  months: number;
  expiresAt: string | null;
  /** True when this receipt had already been converted (a re-sync, not a charge). */
  duplicate?: boolean;
}

/**
 * Buy one month of Plus as a gift, then hand the signed receipt to the server
 * so the grant (and its claim code) exists.
 *
 * Mirrors `purchaseThreads` + `syncThreadPurchaseToBackend` in services/iap.ts:
 * the server identifies the buyer from the JWT, so the appAccountToken is only
 * there to keep Apple's payload well-formed.
 */
export async function purchasePlusGiftConsumable(): Promise<{
  status: 'success' | 'cancelled' | 'pending' | 'unknown';
  grant?: PlusGiftGrant;
}> {
  if (!StoreKit) throw new Error('In-app purchases aren’t available on this device.');

  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  if (!token) throw new Error('Log in to send a gift.');

  const result = await StoreKit.purchase({
    productId: PLUS_GIFT_PRODUCT_ID,
    appAccountToken: uuid(),
  });
  if (result.status !== 'success' || !result.transaction) return { status: result.status };

  const signedTransaction = result.transaction.signedTransactionInfo;
  if (!signedTransaction) {
    // Apple has already charged, so a missing receipt can never be swallowed:
    // the server derives everything from the trusted JWS.
    throw new Error('Apple didn’t return a signed receipt — contact support with your receipt.');
  }

  const res = await fetch(`${API_URL}/api/threads/apple-iap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ signedTransaction }),
  });
  const body = await res.json().catch(() => null as Record<string, any> | null);
  if (!res.ok || !body?.claimCode) {
    throw new Error(
      body?.error?.message || 'Your receipt didn’t register — contact support and nothing is lost.',
    );
  }

  return {
    status: 'success',
    grant: {
      claimCode: String(body.claimCode),
      months: Number(body.months) || 1,
      expiresAt: body.expiresAt ?? null,
      duplicate: !!body.duplicate,
    },
  };
}
