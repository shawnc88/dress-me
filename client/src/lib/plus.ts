/**
 * Be With Me Plus — client status, one fetch for the whole app.
 *
 * Contract (BUILD-CONTRACT.md): `usePlus(): { plus, loading, data, refresh }`.
 * Other lanes import ONLY `usePlus` from here and `PlusBadge` from
 * components/plus/PlusBadge — never a Plus screen.
 *
 * Three things live here and nowhere else:
 *   1. the single in-flight/cached GET /api/plus/me (every badge, chip and
 *      card reads the same snapshot, so a room with 40 Plus members makes one
 *      request, not forty),
 *   2. `openPlusPaywall(source)` — the cross-lane event _app.tsx listens for,
 *   3. the monthly drop signal: the shared socket's `plus:drop`, with a
 *      snapshot-delta fallback for the app opens that miss the live event.
 */
import { useCallback, useEffect, useState } from 'react';
import { getSocket, connectSocket } from '@/utils/socket';
import { shouldUseAppleIAP } from '@/utils/platform';

/** Where a paywall open came from. Used for copy, analytics and the caps. */
export type PlusSource =
  | 'halo'
  | 'balance'
  | 'fanclub'
  | 'entrance'
  | 'replay'
  | 'profile'
  | 'double_impact'
  | 'manual';

export interface PlusMe {
  plus: boolean;
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'NONE';
  interval: 'month' | 'year' | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  nextDropAt: string | null;
  dropThreads: number;
  dropRemaining: number;
  source: 'SELF' | 'GIFT' | null;
  /** 'GRANT' is a gifted month: no card, no renewal, nothing to manage. */
  provider: 'STRIPE' | 'APPLE_IAP' | 'GRANT' | null;
  since: string | null;
  salesEnabled: boolean;
  priceCents: number;
  yearlyPriceCents: number;
  pinsLeftToday: number;
  haloSentThisMonth: number;
  replaysWatchedThisMonth: number;
  stats: { sentThisMonth: number; creatorsBacked: number; level: number };
  /** Additive (server may omit): when this period's drop was credited. */
  lastDropAt?: string | null;
  /** Additive (server may omit): the balance after the latest drop. */
  threadBalance?: number;
}

/** The payload the drop moment renders. */
export interface PlusDropSignal {
  threads: number;
  /** Balance AFTER the drop. Null when the server didn't send one. */
  balance: number | null;
  periodKey: string;
}

/** Fired on `window` when a drop lands (socket or snapshot delta). */
export const PLUS_DROP_EVENT = 'bwm:plus-drop';
/** Fired on `window` after a purchase/cancel/claim so every hook refetches. */
export const PLUS_CHANGED_EVENT = 'bwm:plus-changed';
/** Fired on `window` to open the global paywall sheet. */
export const PLUS_PAYWALL_EVENT = 'bwm:plus-paywall';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** The last drop this browser has already celebrated. */
const DROP_SEEN_KEY = 'bwm_plus_drop_seen';

const EMPTY: PlusMe = {
  plus: false, status: 'NONE', interval: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  nextDropAt: null, dropThreads: 500, dropRemaining: 0, source: null, provider: null, since: null,
  salesEnabled: true, priceCents: 799, yearlyPriceCents: 7999, pinsLeftToday: 0, haloSentThisMonth: 0,
  replaysWatchedThisMonth: 0, stats: { sentThisMonth: 0, creatorsBacked: 0, level: 1 },
};

let cache: PlusMe | null = null;
// Which auth token the cached snapshot belongs to. Plus status is per-account,
// so a cache from another token (or from before sign-in) must never be served.
let cacheToken: string | null = null;
let inflight: Promise<PlusMe> | null = null;
const listeners = new Set<(m: PlusMe) => void>();

function emit(m: PlusMe) {
  listeners.forEach((l) => {
    try { l(m); } catch {}
  });
}

/** The cached snapshot without triggering a fetch — for one-off reads. */
export function getPlusSnapshot(): PlusMe | null {
  return cache;
}

export async function fetchPlusMe(force = false): Promise<PlusMe> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;

  // Signed out: answer EMPTY but do NOT cache it. The global listeners in
  // _app.tsx mount before the auth token is necessarily readable (and before
  // a fresh login writes one), and a cached logged-out answer would make a
  // real member read as non-Plus for the rest of the session.
  if (!token) return EMPTY;

  // A snapshot from a different account is worse than no snapshot.
  if (cacheToken !== token) { cache = null; inflight = null; }
  if (cache && !force) return cache;
  if (inflight && !force) return inflight;

  cacheToken = token;
  inflight = fetch(`${API_URL}/api/plus/me`, { headers: { Authorization: `Bearer ${token}` } })
    .then(async (r) => (r.ok ? ((await r.json()) as PlusMe) : (cache ?? EMPTY)))
    .catch(() => cache ?? EMPTY)
    .then((m) => {
      cache = m;
      inflight = null;
      emit(m);
      // Fallback path for the drop moment: the socket event only reaches a
      // tab that was open when the drop landed. On any later app open, a
      // `lastDropAt` we haven't celebrated yet is the same news.
      maybeSignalDropFromSnapshot(m);
      return m;
    });
  return inflight;
}

/** Call after a purchase/cancel/claim so every mounted usePlus() refreshes. */
export function invalidatePlus() {
  cache = null;
  cacheToken = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PLUS_CHANGED_EVENT));
}

/** Merge a partial update into the cached snapshot and notify subscribers. */
function patchPlus(patch: Partial<PlusMe>) {
  cache = { ...(cache ?? EMPTY), ...patch };
  emit(cache);
}

// ─── The monthly drop ────────────────────────────────────────────────────────
// The server emits `plus:drop` to room `user:${id}` on the SHARED socket
// singleton (utils/socket.ts) — the same one the gift/entrance overlays use.
// Subscribing is idempotent and survives reconnects, because socket.io
// re-registers handlers on the same instance.

let dropWired = false;

function dropSeenKey(): string | null {
  try { return localStorage.getItem(DROP_SEEN_KEY); } catch { return null; }
}

function markDropSeen(periodKey: string) {
  try { localStorage.setItem(DROP_SEEN_KEY, periodKey); } catch {}
}

/** Announce a drop once. Returns false when this one was already celebrated. */
export function signalPlusDrop(signal: PlusDropSignal): boolean {
  if (typeof window === 'undefined') return false;
  if (!signal.periodKey || dropSeenKey() === signal.periodKey) return false;
  markDropSeen(signal.periodKey);
  window.dispatchEvent(new CustomEvent<PlusDropSignal>(PLUS_DROP_EVENT, { detail: signal }));
  return true;
}

function maybeSignalDropFromSnapshot(m: PlusMe) {
  if (!m.plus || !m.lastDropAt) return;
  // periodKey is the drop's date — stable across reloads, unique per month.
  const periodKey = `snapshot:${m.lastDropAt.slice(0, 10)}`;
  if (dropSeenKey() === periodKey) return;
  // A drop older than 48h is history, not news — don't ambush someone who
  // just hasn't opened the app in a while.
  const age = Date.now() - new Date(m.lastDropAt).getTime();
  if (!Number.isFinite(age) || age > 48 * 60 * 60 * 1000) { markDropSeen(periodKey); return; }
  signalPlusDrop({
    threads: m.dropThreads || 500,
    balance: typeof m.threadBalance === 'number' ? m.threadBalance : null,
    periodKey,
  });
}

function wireDropSocket() {
  if (dropWired || typeof window === 'undefined') return;
  const token = localStorage.getItem('token');
  if (!token) return;
  const socket = getSocket() ?? connectSocket(token);
  if (!socket) return;
  dropWired = true;
  socket.on('plus:drop', (payload: { threads?: number; balance?: number; periodKey?: string }) => {
    const threads = payload?.threads ?? 500;
    const balance = typeof payload?.balance === 'number' ? payload.balance : null;
    // The balance moved and this period's drop is now spendable — patch the
    // snapshot so the hub meter and the gift panel's drop chip are right
    // before anyone refetches.
    patchPlus({
      dropRemaining: threads,
      lastDropAt: new Date().toISOString(),
      ...(balance !== null ? { threadBalance: balance } : {}),
    });
    signalPlusDrop({ threads, balance, periodKey: payload?.periodKey || `socket:${new Date().toISOString().slice(0, 10)}` });
  });
}

export function usePlus() {
  const [data, setData] = useState<PlusMe | null>(cache);
  const [loading, setLoading] = useState(!cache);

  const refresh = useCallback(async () => {
    setLoading(true);
    const m = await fetchPlusMe(true);
    setData(m);
    setLoading(false);
  }, []);

  useEffect(() => {
    let alive = true;
    const onUpdate = (m: PlusMe) => { if (alive) setData(m); };
    listeners.add(onUpdate);
    fetchPlusMe().then((m) => { if (alive) { setData(m); setLoading(false); } });
    wireDropSocket();
    const onChanged = () => { fetchPlusMe(true); };
    // Coming back to the tab is when a Stripe Checkout return lands, and the
    // cheapest moment to pick up a sign-in that happened after this mounted.
    const onFocus = () => { wireDropSocket(); fetchPlusMe(); };
    window.addEventListener(PLUS_CHANGED_EVENT, onChanged);
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      listeners.delete(onUpdate);
      window.removeEventListener(PLUS_CHANGED_EVENT, onChanged);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const snapshot = data ?? EMPTY;
  const storeReady = usePlusStoreReady();

  return {
    plus: !!snapshot.plus,
    loading,
    data: snapshot,
    refresh,
    /**
     * Can this device actually sell Plus right now? Web/Android: the server's
     * sales flag. iOS: the flag AND a real StoreKit product — until
     * `bwm_plus_monthly` is approved in App Store Connect there is no purchase
     * path, so every upsell entry point hides itself (Guideline 3.1.1).
     */
    plusPurchasable: snapshot.salesEnabled && storeReady,
  };
}

/**
 * iOS-only gate: true once StoreKit confirms `bwm_plus_monthly` exists.
 * Non-iOS resolves to true immediately. Starts `false` on iOS so an upsell
 * never flashes in and then disappears.
 */
function usePlusStoreReady(): boolean {
  const [ready, setReady] = useState<boolean>(() => !isApplePlatform());
  useEffect(() => {
    if (!isApplePlatform()) { setReady(true); return; }
    let alive = true;
    // Lazy import: keeps the StoreKit bridge + zustand store out of the
    // bundle for every component that only needs a badge.
    import('@/services/iap')
      .then(async (iap) => {
        const ok = await iap.ensurePlusProductLoaded();
        if (alive) setReady(ok);
      })
      .catch(() => { if (alive) setReady(false); });
    return () => { alive = false; };
  }, []);
  return ready;
}

function isApplePlatform(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return shouldUseAppleIAP();
  } catch {
    return false;
  }
}

/** Open the Plus paywall from anywhere (lane B1 mounts the listener in _app). */
export function openPlusPaywall(source: PlusSource = 'manual') {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PLUS_PAYWALL_EVENT, { detail: { source } }));
}
