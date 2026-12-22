import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * StoreKit 2 bridge for Apple In-App Purchases.
 * Only works when running inside the native iOS Capacitor shell.
 * On web, all methods return graceful fallbacks.
 */

// Type definitions for the native plugin
interface StoreKitProduct {
  id: string;
  displayName: string;
  description: string;
  displayPrice: string;
  price: number;
  type: string;
  subscriptionPeriod?: { unit: 'month' | 'year'; value: number };
}

interface StoreKitTransaction {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  purchaseDate: number;
  expiresDate?: number;
  appAccountToken?: string;
  isUpgraded?: boolean;
  revocationDate?: number;
  /** Bundle ID of the app that owns this transaction — required for server verification. */
  bundleId?: string;
  /**
   * The raw JWS (signedTransactionInfo) from StoreKit 2. The only thing the
   * server accepts: the parsed fields beside it prove nothing.
   */
  signedTransactionInfo?: string;
}

interface StoreKitPluginInterface {
  getProducts(options: { productIds: string[] }): Promise<{ products: StoreKitProduct[] }>;
  purchase(options: { productId: string; appAccountToken?: string }): Promise<{
    status: 'success' | 'cancelled' | 'pending' | 'unknown';
    transaction?: StoreKitTransaction;
  }>;
  restorePurchases(): Promise<{ transactions: StoreKitTransaction[]; count: number }>;
  getActiveSubscriptions(): Promise<{ subscriptions: StoreKitTransaction[] }>;
  addListener(event: 'transactionUpdate', callback: (data: StoreKitTransaction) => void): Promise<any>;
}

// Register the native plugin. Always register at runtime on the client — `registerPlugin`
// returns a JS proxy regardless of platform, and runtime calls only succeed on iOS native.
// Previously this was conditionally `null` based on `Capacitor.getPlatform() === 'ios'`
// evaluated at module load, which got baked in as `null` during Next.js SSR (where
// platform is 'web') and never re-evaluated on the iOS WebView — causing thread/sub
// purchases to fall through to Stripe and violating App Store Guideline 3.1.1.
const StoreKit: StoreKitPluginInterface | null = typeof window === 'undefined'
  ? null
  : registerPlugin<StoreKitPluginInterface>('StoreKit');

// Subscription product IDs. bwm2_* is the original approved generation (IDs,
// display names, and prices all match: Supporter $4.99 / VIP $19.99 / Inner
// Circle $39.99 monthly, yearly ≈ 2 months free). The bwm_* generation lives
// in an ASC subscription group whose group version got permanently wedged
// IN_REVIEW by a canceled submission, so the subs were recreated in a fresh
// group under bwm2_* IDs. The original un-prefixed products had crossed
// IDs/prices and were deleted.
//
// MEMBERSHIP SLOTS: Apple allows ONE active auto-renewing subscription per
// subscription group per Apple ID — so a single group caps fans at one creator
// membership on iOS. The bwm_s2..s5 groups repeat the exact same six products
// in additional ASC groups ("slots"); assigning each creator membership to a
// free group lets a fan support up to 5 creators concurrently. Slots are an
// implementation detail — users never see or pick them.
const TIER_PRODUCT_SUFFIXES = [
  'supporter_monthly',
  'vip_monthly',
  'inner_circle_monthly',
  'supporter_yearly',
  'vip_yearly',
  'inner_circle_yearly',
] as const;

// Index 0 = original "Creator Tiers v2" group; 1..4 = slot groups s2..s5.
export const MEMBERSHIP_SLOT_GROUPS: string[][] = [
  TIER_PRODUCT_SUFFIXES.map(s => `bwm2_${s}`),
  TIER_PRODUCT_SUFFIXES.map(s => `bwm_s2_${s}`),
  TIER_PRODUCT_SUFFIXES.map(s => `bwm_s3_${s}`),
  TIER_PRODUCT_SUFFIXES.map(s => `bwm_s4_${s}`),
  TIER_PRODUCT_SUFFIXES.map(s => `bwm_s5_${s}`),
];

export const SUBSCRIPTION_PRODUCT_IDS = MEMBERSHIP_SLOT_GROUPS.flat();

// Consumable thread/coin product IDs (must match App Store Connect + backend)
export const THREAD_PRODUCT_IDS = [
  'bwm_threads_500',
  'bwm_threads_1200',
  'bwm_threads_3500',
  'bwm_threads_8000',
] as const;

// Map Apple consumable product IDs to coin counts (must match backend APPLE_THREAD_PRODUCTS)
// Display only: the server decides what is credited.
export const THREAD_PRODUCT_MAP: Record<string, number> = {
  bwm_threads_500: 500,
  bwm_threads_1200: 1200,
  bwm_threads_3500: 3125,
  bwm_threads_8000: 6250,
  // Legacy consumables (removed from sale; IDs undercounted the granted amount)
  threads_500: 500,
  threads_1050: 1200,
  threads_5500: 3500,
  threads_11500: 8000,
};

// Be With Me Plus — the platform membership (NOT a creator membership).
// It MUST live in its own App Store Connect subscription group: Apple allows
// one active subscription per group per Apple ID, so putting Plus in a
// membership slot group (bwm2_*, bwm_s2..s5_*) would make buying Plus
// *replace* whichever creator membership the fan already has.
export const PLUS_PRODUCT_IDS = [
  'bwm_plus_monthly',
  'bwm_plus_yearly',
] as const;

export const PLUS_MONTHLY_PRODUCT_ID = 'bwm_plus_monthly';

// Combined product IDs for loading
export const PRODUCT_IDS = [
  ...SUBSCRIPTION_PRODUCT_IDS,
  ...THREAD_PRODUCT_IDS,
  ...PLUS_PRODUCT_IDS,
] as const;

// Map product IDs to tier names and billing intervals.
// Must stay in sync with APPLE_PRODUCT_TIER_MAP on the server.
// ORDER MATTERS: getProductForTier() takes the FIRST entry matching a tier +
// interval, so the live bwm_* products must stay above the legacy block.
export const PRODUCT_TIER_MAP: Record<string, { tier: string; interval: 'month' | 'year' }> = {
  // Live generations: bwm2 (group 0) + slot groups s2..s5 — identical tiers.
  ...Object.fromEntries(
    MEMBERSHIP_SLOT_GROUPS.flat().map((id) => {
      const interval: 'month' | 'year' = id.endsWith('_yearly') ? 'year' : 'month';
      const tier = id.includes('inner_circle') ? 'INNER_CIRCLE' : id.includes('vip') ? 'VIP' : 'SUPPORTER';
      return [id, { tier, interval }];
    }),
  ),
  // bwm_* generation (wedged ASC group, never sold — kept for safety)
  bwm_supporter_monthly: { tier: 'SUPPORTER', interval: 'month' },
  bwm_supporter_yearly: { tier: 'SUPPORTER', interval: 'year' },
  bwm_vip_monthly: { tier: 'VIP', interval: 'month' },
  bwm_vip_yearly: { tier: 'VIP', interval: 'year' },
  bwm_inner_circle_monthly: { tier: 'INNER_CIRCLE', interval: 'month' },
  bwm_inner_circle_yearly: { tier: 'INNER_CIRCLE', interval: 'year' },
  // Legacy crossed products (removed from sale after the 3.0 rejection; kept so
  // historical transactions still resolve). The $44.99 Inner Circle product was
  // created under ID `supporter_monthly` and vice versa — Apple never allowed
  // renaming an ID, hence this generation was abandoned. Do not "correct" the
  // crossed tiers below: for these old IDs the swap reflects the real price.
  supporter_monthly: { tier: 'INNER_CIRCLE', interval: 'month' },
  supporter_yearly: { tier: 'INNER_CIRCLE', interval: 'year' },
  vip_monthly: { tier: 'VIP', interval: 'month' },
  vip_yearly: { tier: 'VIP', interval: 'year' },
  inner_circle_monthly: { tier: 'SUPPORTER', interval: 'month' },
  inner_circle_yearly: { tier: 'SUPPORTER', interval: 'year' },
};

/**
 * Which membership slot group a product belongs to. Legacy generations
 * (bwm_*, un-prefixed) predate the slot scheme and count against group 0 —
 * conservative: they can never free up a slot they don't really occupy.
 * Returns -1 for non-membership products (thread packs).
 */
export function slotGroupIndexOf(productId: string): number {
  const idx = MEMBERSHIP_SLOT_GROUPS.findIndex(group => group.includes(productId));
  if (idx >= 0) return idx;
  return PRODUCT_TIER_MAP[productId] ? 0 : -1;
}

/**
 * Pick the product for a NEW creator membership: the (tier, interval) product
 * of the first slot group that (a) has no active subscription on this Apple ID
 * and (b) actually loaded from StoreKit — unapproved slot products don't load
 * in production, so pre-approval this naturally degrades to "no free slot"
 * and the caller falls back to the switch flow.
 */
export function pickFreeSlotProduct<T extends { id: string }>(
  loadedProducts: T[],
  tierName: string,
  interval: 'month' | 'year',
  activeProductIds: string[],
): T | undefined {
  const used = new Set(activeProductIds.map(slotGroupIndexOf).filter(i => i >= 0));
  for (let i = 0; i < MEMBERSHIP_SLOT_GROUPS.length; i++) {
    if (used.has(i)) continue;
    const product = productForTierInGroup(loadedProducts, tierName, interval, i);
    if (product) return product;
  }
  return undefined;
}

/**
 * The (tier, interval) product WITHIN a specific slot group, if it loaded.
 * Plan changes (upgrade/downgrade/switch-tier) must purchase inside the same
 * group as the existing subscription so Apple treats it as a plan change and
 * prorates — buying in a different group would open a second subscription.
 */
export function productForTierInGroup<T extends { id: string }>(
  loadedProducts: T[],
  tierName: string,
  interval: 'month' | 'year',
  groupIndex: number,
): T | undefined {
  const group = MEMBERSHIP_SLOT_GROUPS[groupIndex];
  if (!group) return undefined;
  for (const productId of group) {
    const mapping = PRODUCT_TIER_MAP[productId];
    if (!mapping || mapping.tier !== tierName || mapping.interval !== interval) continue;
    const product = loadedProducts.find(p => p.id === productId);
    if (product) return product;
  }
  return undefined;
}

/**
 * Check if Apple IAP is available (running on native iOS).
 * Evaluated at runtime, NOT cached — must work after Capacitor's WebView injects
 * the platform bridge on iOS.
 */
export function isIAPAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Capacitor.getPlatform() === 'ios' && StoreKit !== null;
}

// The last successful getProducts() result. Lets any caller ask "did
// StoreKit return product X?" without going through the zustand store (which
// a hook in lib/plus.ts cannot import without dragging React state in).
let lastLoadedProducts: StoreKitProduct[] = [];

/**
 * Load subscription products from Apple.
 */
export async function loadProducts(): Promise<StoreKitProduct[]> {
  if (!StoreKit) return [];
  void retryPendingTransactions();
  try {
    const result = await StoreKit.getProducts({ productIds: [...PRODUCT_IDS] });
    lastLoadedProducts = result.products || [];
    return lastLoadedProducts;
  } catch (err) {
    console.error('Failed to load IAP products:', err);
    return [];
  }
}

/**
 * Initiate a creator-subscription IAP purchase.
 *
 * Flow:
 *   1. Generate a proper random UUID for `appAccountToken`.
 *   2. POST /api/fan-subscriptions/prepare-iap so the server persists
 *      (appAccountToken → userId, creatorId, tierId) before StoreKit fires.
 *   3. Call StoreKit.purchase with the same token.
 *   4. When Apple's webhook arrives, the server looks up the mapping and
 *      activates the FanSubscription.
 *
 * Earlier versions packed `userId:creatorId` into the token and tried to
 * split() it out on the server. That didn't work (tokens must be UUIDs)
 * and silently dropped every Apple subscription webhook.
 */
export async function purchaseProduct(
  productId: string,
  _userId: string,
  creatorId: string,
  tierId: string,
): Promise<{ status: string; transaction?: StoreKitTransaction }> {
  if (!StoreKit) {
    throw new Error('In-App Purchases not available on this platform');
  }

  const appAccountToken = generateRandomUUID();

  // Register the intent server-side so the webhook can resolve user+creator
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  if (!token) throw new Error('Not authenticated');
  const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  const prepRes = await fetch(`${API_URL}/api/fan-subscriptions/prepare-iap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ appAccountToken, creatorId, tierId }),
  });
  if (!prepRes.ok) {
    const msg = await prepRes.json().catch(() => ({}));
    throw new Error(msg?.error?.message || 'Failed to prepare IAP purchase');
  }

  rememberBuyer(appAccountToken, creatorId);
  const result = await StoreKit.purchase({
    productId,
    appAccountToken,
  });

  // Settle here rather than in the caller, so a failure reaches the buyer.
  if (result.status === 'success' && result.transaction) {
    await submitTransaction(result.transaction, creatorId);
  }
  return result;
}


// ─── Be With Me Plus ────────────────────────────────────────────────────────
// Everything below mirrors the creator-membership flow above
// (prepare-iap → StoreKit → server verify), with two differences: the server
// mints the appAccountToken (there is no creator/tier to bind), and the
// product is checked for existence before any Plus UI is shown — until
// `bwm_plus_monthly` is approved in App Store Connect, StoreKit returns
// nothing for it and every Plus purchase path on iOS hides itself.

/** The Plus product StoreKit actually returned, if any. */
export function getPlusProduct(
  productId: string = PLUS_MONTHLY_PRODUCT_ID,
): StoreKitProduct | undefined {
  return lastLoadedProducts.find(p => p.id === productId);
}

/**
 * Is there a real, purchasable Plus product on this device? False on web and
 * on any iOS build whose ASC product isn't approved yet. Synchronous — call
 * `ensurePlusProductLoaded()` first if products may not be loaded.
 */
export function isPlusProductAvailable(
  productId: string = PLUS_MONTHLY_PRODUCT_ID,
): boolean {
  return !!getPlusProduct(productId);
}

/** Load products if needed, then answer `isPlusProductAvailable()`. */
export async function ensurePlusProductLoaded(
  productId: string = PLUS_MONTHLY_PRODUCT_ID,
): Promise<boolean> {
  if (!isIAPAvailable()) return false;
  if (lastLoadedProducts.length === 0) await loadProducts();
  return isPlusProductAvailable(productId);
}

/**
 * Buy Be With Me Plus through StoreKit.
 *
 * Flow (mirror of purchaseProduct):
 *   1. POST /api/plus/prepare-iap → the server persists
 *      (appAccountToken → userId, productId) and returns the token,
 *   2. StoreKit.purchase with that token,
 *   3. hand the signed transaction to the server so Plus turns on now instead
 *      of whenever Apple's webhook arrives. If that fails this throws with a
 *      message for the buyer, and the transaction is kept for a retry.
 */
export async function purchasePlus(
  productId: string = PLUS_MONTHLY_PRODUCT_ID,
): Promise<{ status: string; transaction?: StoreKitTransaction }> {
  if (!StoreKit) {
    throw new Error('In-App Purchases not available on this platform');
  }

  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  if (!token) throw new Error('Not authenticated');
  const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

  const prepRes = await fetch(`${API_URL}/api/plus/prepare-iap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ productId }),
  });
  if (!prepRes.ok) {
    const msg = await prepRes.json().catch(() => ({}));
    throw new Error(msg?.error?.message || 'Failed to prepare the Plus purchase');
  }
  const prep = await prepRes.json().catch(() => ({} as any));
  // The server owns the token; fall back to a local UUID only if it didn't
  // send one, so StoreKit still gets a well-formed value.
  const appAccountToken: string = prep?.appAccountToken || generateRandomUUID();

  rememberBuyer(appAccountToken);
  const result = await StoreKit.purchase({ productId, appAccountToken });

  if (result.status === 'success' && result.transaction) {
    await verifyPlusTransaction(result.transaction);
  }

  return result;
}

/**
 * Hand a Plus StoreKit transaction to the server for verification.
 * Shares the subscription restore endpoint — the server maps
 * `bwm_plus_*` product ids to the PLUS tier, so no creatorId is sent.
 */
export async function verifyPlusTransaction(tx: StoreKitTransaction): Promise<void> {
  await submitTransaction(tx);
}

/**
 * Restore a previously-bought Plus subscription. True only when the server
 * accepted one; false when this Apple ID has none; throws when one was found
 * but could not be turned on, so the caller shows why.
 */
export async function restorePlus(): Promise<boolean> {
  const transactions = await restorePurchases();
  const plusTx = transactions.filter(t => (PLUS_PRODUCT_IDS as readonly string[]).includes(t.productId));
  if (plusTx.length === 0) return false;
  let restored = false;
  let failure: unknown;
  for (const tx of plusTx) {
    try {
      await verifyPlusTransaction(tx);
      restored = true;
    } catch (err) {
      failure = err;
    }
  }
  if (!restored) throw failure;
  return true;
}

/**
 * Purchase threads (consumable IAP).
 * @param productId - Apple product ID (e.g. 'threads_500')
 * @param userId - User ID for backend crediting
 * @returns Purchase result
 */
export async function purchaseThreads(
  productId: string,
  userId: string,
): Promise<{ status: string; transaction?: StoreKitTransaction }> {
  if (!StoreKit) {
    throw new Error('In-App Purchases not available on this platform');
  }

  // Consumable (thread pack) purchases: server uses the authenticated JWT to
  // identify the user, not the appAccountToken. Send a random UUID so Apple
  // still receives a well-formed token but no mapping lookup is required.
  void userId; // retained in signature for API symmetry with purchaseProduct
  const appAccountToken = generateRandomUUID();
  rememberBuyer(appAccountToken);
  const result = await StoreKit.purchase({ productId, appAccountToken });

  // Settle here rather than in the caller, so a failure reaches the buyer.
  if (result.status === 'success' && result.transaction) {
    await submitTransaction(result.transaction);
  }
  return result;
}

/**
 * Sync a consumable thread purchase to the backend.
 * Credits threads to the user's account.
 */
export async function syncThreadPurchaseToBackend(
  transaction: StoreKitTransaction,
): Promise<{ balance: number }> {
  const data = await submitTransaction(transaction);
  return { balance: data.balance };
}

/**
 * Restore all previous purchases.
 * Returns verified transactions that can be sent to backend.
 */
export async function restorePurchases(): Promise<StoreKitTransaction[]> {
  if (!StoreKit) return [];
  // Coin packs are not in Apple's restore list, so this is their second chance.
  await retryPendingTransactions();
  const result = await StoreKit.restorePurchases();
  return result.transactions || [];
}

/**
 * Get currently active subscriptions.
 */
export async function getActiveSubscriptions(): Promise<StoreKitTransaction[]> {
  if (!StoreKit) return [];
  const result = await StoreKit.getActiveSubscriptions();
  return result.subscriptions || [];
}

/**
 * Listen for transaction updates (renewals, cancellations, etc.).
 */
export function onTransactionUpdate(callback: (tx: StoreKitTransaction) => void): void {
  if (!StoreKit) return;
  StoreKit.addListener('transactionUpdate', callback);
}

/**
 * Sync restored/purchased transactions to our backend. Throws when none could
 * be turned on.
 */
export async function syncTransactionsToBackend(
  transactions: StoreKitTransaction[],
  creatorId: string,
): Promise<{ count: number }> {
  let count = 0;
  let failure: unknown;
  for (const tx of transactions) {
    const isPlus = (PLUS_PRODUCT_IDS as readonly string[]).includes(tx.productId);
    try {
      await submitTransaction(tx, isPlus ? undefined : creatorId);
      count++;
    } catch (err) {
      failure = err;
    }
  }
  if (count === 0 && failure) throw failure;
  return { count };
}

// ─── Getting a paid transaction to the server ───────────────────────────────
// The native shell finishes a transaction the moment Apple confirms it, so
// Apple will not offer it again. Every signed transaction is therefore written
// to this device BEFORE it is sent, and only removed once the server accepts
// it or refuses it for good. The server credits each one once, so sending a
// saved transaction again is always safe.

interface PendingTransaction {
  signedTransaction: string;
  productId: string;
  creatorId?: string;
}

const PENDING_PREFIX = 'iap_pending:';
const BUYERS_KEY = 'iap_buyers';
// Refusals that will not change by asking again. Anything else (offline, 401,
// 429, 5xx) keeps the transaction.
const FINAL_STATUSES = [400, 403, 404, 409, 410, 422, 501];
// This session's answers per account, so a caller that syncs again does not re-send.
const accepted = new Map<string, any>();

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) || 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}

/** The signed-in account, from the token the server will read. */
function currentUserId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const part = localStorage.getItem('token')!.split('.')[1];
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).userId || null;
  } catch {
    return null;
  }
}

/** Note who is buying, so a purchase Apple approves later goes to them. */
function rememberBuyer(appAccountToken: string, creatorId?: string) {
  const buyers = readJson<{ token: string; userId: string | null; creatorId?: string }[]>(BUYERS_KEY, []);
  buyers.push({ token: appAccountToken.toLowerCase(), userId: currentUserId(), creatorId });
  try {
    localStorage.setItem(BUYERS_KEY, JSON.stringify(buyers.slice(-30)));
  } catch {}
}

function buyerOf(tx: StoreKitTransaction) {
  const token = tx.appAccountToken?.toLowerCase();
  return token
    ? readJson<{ token: string; userId: string | null; creatorId?: string }[]>(BUYERS_KEY, []).find(b => b.token === token)
    : undefined;
}

function savePending(userId: string, item: PendingTransaction) {
  const items = readJson<PendingTransaction[]>(PENDING_PREFIX + userId, []);
  if (items.some(i => i.signedTransaction === item.signedTransaction)) return;
  try {
    localStorage.setItem(PENDING_PREFIX + userId, JSON.stringify([...items, item]));
  } catch (err) {
    console.error('Could not save the App Store transaction on this device:', err);
  }
}

function removePending(userId: string, signedTransaction: string) {
  const left = readJson<PendingTransaction[]>(PENDING_PREFIX + userId, [])
    .filter(i => i.signedTransaction !== signedTransaction);
  try {
    if (left.length) localStorage.setItem(PENDING_PREFIX + userId, JSON.stringify(left));
    else localStorage.removeItem(PENDING_PREFIX + userId);
  } catch {}
}

/** Send one saved transaction and settle it. Returns the server's answer. */
async function sendPending(userId: string, item: PendingTransaction): Promise<any> {
  const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  const { signedTransaction, productId, creatorId } = item;
  const isSubscription = !!PRODUCT_TIER_MAP[productId]
    || (PLUS_PRODUCT_IDS as readonly string[]).includes(productId);
  const keptMessage = 'Apple took your payment, but we could not add it to your account yet. '
    + 'It is saved on this phone and we will keep trying, so please do not buy it again.';

  let res: Response;
  try {
    res = await fetch(`${API_URL}${isSubscription ? '/api/fan-subscriptions/restore' : '/api/threads/apple-iap'}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('token')}`,
      },
      body: JSON.stringify(
        isSubscription ? { signedTransactions: [{ signedTransaction, creatorId }] } : { signedTransaction },
      ),
    });
  } catch {
    throw new Error(keptMessage);
  }

  const data = await res.json().catch(() => null);
  // Restore answers 200 with a count of 0 when it could not use the
  // transaction. Subscriptions also stay in Apple's own restore list.
  const refused = isSubscription && res.ok && data && !data.count;
  if (res.ok && data && !refused) {
    accepted.set(`${userId}:${signedTransaction}`, data);
    removePending(userId, signedTransaction);
    return data;
  }
  if (refused || FINAL_STATUSES.includes(res.status)) {
    removePending(userId, signedTransaction);
    const reason = data?.error?.message || data?.errors?.[0]?.message;
    throw new Error(
      reason || 'We could not add this App Store purchase to your account. Contact support and we will sort it out.',
    );
  }
  throw new Error(keptMessage);
}

/** Save a transaction, then hand it to the server. Throws a message for the buyer. */
async function submitTransaction(tx: StoreKitTransaction, creatorId?: string): Promise<any> {
  const signedTransaction = tx.signedTransactionInfo;
  if (!signedTransaction) {
    throw new Error('The App Store did not send proof of this purchase. Tap Restore Purchases, or contact support.');
  }
  const userId = currentUserId();
  if (!userId) throw new Error('Not authenticated');
  const known = accepted.get(`${userId}:${signedTransaction}`);
  if (known) return known;

  const item = { signedTransaction, productId: tx.productId, creatorId };
  savePending(userId, item);
  return sendPending(userId, item);
}

let retrying: Promise<void> | null = null;

/** Re-send everything saved for the signed-in account. Never throws. */
export function retryPendingTransactions(): Promise<void> {
  const userId = currentUserId();
  if (!userId || !isIAPAvailable()) return Promise.resolve();
  retrying ??= (async () => {
    for (const item of readJson<PendingTransaction[]>(PENDING_PREFIX + userId, [])) {
      if (currentUserId() !== userId) return;
      await sendPending(userId, item).catch((err) => console.warn('Saved App Store purchase:', err.message));
    }
  })().finally(() => { retrying = null; });
  return retrying;
}

// Purchases approved later (Ask to Buy) and renewals arrive here instead of in
// the purchase call. Save them for whoever bought them, then send.
if (isIAPAvailable()) {
  onTransactionUpdate((tx) => {
    const buyer = buyerOf(tx);
    const userId = buyer?.userId || currentUserId();
    if (!userId || !tx.signedTransactionInfo || tx.revocationDate) return;
    savePending(userId, {
      signedTransaction: tx.signedTransactionInfo,
      productId: tx.productId,
      creatorId: buyer?.creatorId,
    });
    void retryPendingTransactions();
  });
  void retryPendingTransactions();
  window.addEventListener('online', () => void retryPendingTransactions());
}

/**
 * Generate a proper random UUID v4 for Apple's `appAccountToken`.
 *
 * Apple requires a UUID here. Earlier versions hashed `userId:creatorId`
 * into a UUID-shaped string, which was (a) not a spec-valid UUID and
 * (b) guaranteed to collide. We now generate a random UUID and persist
 * the (token → userId, creatorId) mapping server-side via `/prepare-iap`.
 */
function generateRandomUUID(): string {
  // crypto.randomUUID() is available in all modern browsers + iOS WebKit
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for older runtimes — still spec-valid UUID v4
  const bytes = new Uint8Array(16);
  (typeof crypto !== 'undefined' ? crypto : { getRandomValues: (b: Uint8Array) => {
    for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
    return b;
  } }).getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
