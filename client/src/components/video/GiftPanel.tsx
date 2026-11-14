import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Lock, Plus as PlusIcon } from 'lucide-react';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { haptic } from '@/utils/native';
import { track, trackPlusPromptShown } from '@/lib/analytics';
import { GIFTS_BY_COST, getGift, type GiftDef } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import { usePlus, openPlusPaywall } from '@/lib/plus';
import PlusBadge from '@/components/plus/PlusBadge';
// Gift artwork + reveal preloading. These helpers carry no three.js — the
// stage itself loads lazily the first time a gift plays.
import { preloadGiftManifest, preloadGiftModel, thumbUrl, markThumbMissing, onManifestChange } from '@/components/live-effects/glb';
// Club pools (wave 2) — the sheets mount from here so the panel keeps owning
// the balance and the top-up path; `usePool` hides itself when the server has
// no pools endpoint.
import ClubPoolSheet, { ClubPoolOpener } from '@/components/video/ClubPoolSheet';
import { usePool, formatPoolClock, poolTimeLeft } from '@/lib/pools';

const COMBO_WINDOW_MS = 5000;
const LONG_PRESS_MS = 400;
const QUANTITIES = [1, 10, 99] as const;

/** A send that outran the balance. Survives the Stripe redirect / StoreKit reload. */
const PENDING_KEY = 'bwm:pending-gift';
const PENDING_TTL_MS = 10 * 60 * 1000;

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface Pack {
  id: string;
  coins: number;
  priceLabel: string;
  usdAmount: number;
  bonusLabel?: string;
}

/** Mirror of server THREAD_PACKAGES — used until /api/threads/packages answers. */
const FALLBACK_PACKS: Pack[] = [
  { id: 'pack_500', coins: 500, priceLabel: '$4.99', usdAmount: 499 },
  { id: 'pack_1050', coins: 1200, priceLabel: '$9.99', usdAmount: 999, bonusLabel: '+20%' },
  { id: 'pack_5500', coins: 3125, priceLabel: '$24.99', usdAmount: 2499, bonusLabel: '+25%' },
  { id: 'pack_11500', coins: 6250, priceLabel: '$49.99', usdAmount: 4999, bonusLabel: '+25%' },
];

interface PendingSend {
  streamId: string;
  giftType: string;
  quantity: number;
  at: number;
  /**
   * True only when the fan tapped the fused "Add N & send" CTA. A bare 402
   * parks the selection but never arms an automatic send — nobody's threads
   * get spent by a page reload.
   */
  armed: boolean;
}

function readPending(): PendingSend | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingSend;
    if (!p?.giftType || Date.now() - p.at > PENDING_TTL_MS) {
      sessionStorage.removeItem(PENDING_KEY);
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

function writePending(p: PendingSend | null) {
  if (typeof window === 'undefined') return;
  try {
    if (p) sessionStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {}
}

/**
 * Does an armed send exist for this room? The room page calls this on mount so
 * a fan coming back from Stripe/StoreKit lands with the sheet already open and
 * the gift they picked already going out.
 */
export function hasArmedGift(streamId: string): boolean {
  const p = readPending();
  return !!p && p.streamId === streamId && p.armed;
}

/**
 * Tile artwork — the authored 256² render from public/gifts/thumbs/<id>.png
 * (manifest-aware). A 404 falls back to the emoji for the session, so a tile
 * is never blank.
 */
function GiftArt({ gift, size = 40 }: { gift: GiftDef; size?: number }) {
  const [, bump] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => onManifestChange(() => bump((n) => n + 1)), []);
  const src = failed ? null : thumbUrl(gift.id);
  if (!src) {
    return (
      <span className="block leading-none" style={{ fontSize: size * 0.6 }} aria-hidden>
        {gift.emoji}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      decoding="async"
      draggable={false}
      className="mx-auto block object-contain"
      style={{ width: size, height: size, filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.45))' }}
      onError={() => {
        markThumbMissing(gift.id);
        setFailed(true);
      }}
    />
  );
}

interface GiftPanelProps {
  streamId: string;
  onClose: () => void;
  /** For the context line — "to Amira · Night Desk". */
  creatorName?: string;
  streamTitle?: string;
  /** The creator's Double Impact window, when one is running right now. */
  doubleImpact?: { active: boolean; label?: string | null } | null;
}

export function GiftPanel({ streamId, onClose, creatorName, streamTitle, doubleImpact }: GiftPanelProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  // Combo: the panel STAYS OPEN after a send and the button escalates
  // ("Send again ×2 ×3…") inside a rolling window — repeat gifting is the
  // core behavior, the old auto-close+1s debounce actively suppressed it.
  const [combo, setCombo] = useState(0);
  const [comboLeft, setComboLeft] = useState(0);
  const [bursts, setBursts] = useState<number[]>([]);
  const comboTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const comboEndRef = useRef(0);
  const lastSendRef = useRef(0);

  const [balance, setBalance] = useState<number | null>(null);
  const [showBuy, setShowBuy] = useState(false);
  const [packs, setPacks] = useState<Pack[]>(FALLBACK_PACKS);

  const reduceMotion = useReducedMotion();
  const { plus, data: plusData, plusPurchasable } = usePlus();
  // Nothing unpurchasable is ever shown. `plusPurchasable` folds in both the
  // server kill switch and the iOS StoreKit gate (Guideline 3.1.1: never show
  // a product the store can't sell), so on an iOS build without the Plus
  // product the Halo tile and every Plus line leave the panel entirely.
  const plusOffered = plusPurchasable || plus;

  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  // Each in-room Plus line reports itself exactly once so the prompt→paywall
  // →purchase funnel is readable (B1's plus_prompt_shown contract).
  const promptsSeenRef = useRef<Set<string>>(new Set());

  // Fan club: 3 gifts to this creator unlocks a one-tap join (badge + list).
  const creatorIdRef = useRef<string | null>(null);
  const [club, setClub] = useState<{
    member: boolean; eligible: boolean; giftCount: number; count: number; threshold: number;
  } | null>(null);
  const [joiningClub, setJoiningClub] = useState(false);

  // ─── Club pool (wave 2) ───
  // One pool per room, read from the shared store. `poolsAvailable !== true`
  // (no endpoint yet, or still asking) hides every pool affordance.
  const { pool, available: poolsAvailable } = usePool(streamId);
  const [poolSheet, setPoolSheet] = useState(false);
  const [poolOpener, setPoolOpener] = useState(false);
  const [poolClock, setPoolClock] = useState(0);

  const gifts = useMemo(
    () => GIFTS_BY_COST.filter((g) => !(g.plusOnly && !plusOffered)),
    [plusOffered]
  );
  const selectedGift: GiftDef | undefined = useMemo(
    () => gifts.find((g) => g.id === selected),
    [gifts, selected]
  );
  const lineCost = selectedGift ? selectedGift.cost * quantity : 0;
  const short = balance !== null && selectedGift ? Math.max(0, lineCost - balance) : 0;

  /** The two smallest packs that cover the shortfall — never a menu, just a choice. */
  const coveringPacks = useMemo(() => {
    if (short <= 0) return [];
    const sorted = [...packs].sort((a, b) => a.coins - b.coins);
    const covering = sorted.filter((p) => p.coins >= short);
    return (covering.length ? covering : sorted.slice(-2)).slice(0, 2);
  }, [packs, short]);
  const [packChoice, setPackChoice] = useState(0);
  const fusedPack = coveringPacks[Math.min(packChoice, coveringPacks.length - 1)];

  const refreshBalance = useCallback(async () => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return null;
    try {
      const r = await fetch(`${API_URL}/api/threads/balance`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) return null;
      const d = await r.json();
      if (d?.balance != null) {
        setBalance(d.balance);
        return d.balance as number;
      }
    } catch {}
    return null;
  }, []);

  const refreshClub = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return;
      if (!creatorIdRef.current) {
        const sr = await fetch(`${API_URL}/api/streams/${streamId}`);
        const sd = sr.ok ? await sr.json() : null;
        creatorIdRef.current = sd?.stream?.creatorId || sd?.stream?.creator?.id || null;
      }
      if (!creatorIdRef.current) return;
      const r = await fetch(`${API_URL}/api/fan-club/${creatorIdRef.current}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok) setClub(await r.json());
    } catch {}
  }, [streamId]);

  useEffect(() => { refreshClub(); }, [refreshClub]);
  useEffect(() => { refreshBalance(); }, [refreshBalance]);

  // Real pack prices (and bonuses) come from the server so the fused CTA can
  // never quote a price the checkout won't honor.
  useEffect(() => {
    let alive = true;
    fetch(`${API_URL}/api/threads/packages`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !Array.isArray(d?.packages)) return;
        const live = d.packages
          .filter((p: any) => p?.active !== false)
          .map((p: any) => ({
            id: p.id,
            coins: p.coins,
            priceLabel: p.priceLabel,
            usdAmount: p.usdAmount,
            bonusLabel: p.bonusLabel ? `+${String(p.bonusLabel).replace(/[^0-9]/g, '')}%` : undefined,
          }));
        if (live.length) setPacks(live);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  async function joinClub() {
    const token = localStorage.getItem('token');
    if (!token || !creatorIdRef.current) return;
    setJoiningClub(true);
    try {
      const r = await fetch(`${API_URL}/api/fan-club/${creatorIdRef.current}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok) {
        haptic('heavy');
        await refreshClub();
      }
    } catch {}
    setJoiningClub(false);
  }

  /**
   * One send path. `override` lets the resume-after-purchase flow fire a gift
   * the panel isn't currently showing (the sheet may have been remounted).
   */
  const sendGift = useCallback(
    async (override?: { giftType: string; quantity: number }) => {
      const giftId = override?.giftType ?? selected;
      const qty = override?.quantity ?? quantity;
      const gift = GIFTS_BY_COST.find((g) => g.id === giftId);
      if (!gift) return false;

      // Just enough debounce to stop accidental double-fires
      const now = Date.now();
      if (now - lastSendRef.current < 250) return false;
      lastSendRef.current = now;

      setSending(true);
      setError('');
      try {
        const token = localStorage.getItem('token');
        if (!token) throw new Error('Please log in to send gifts');

        const res = await fetch(`${API_URL}/api/threads/gift`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            streamId,
            giftType: gift.id,
            surface: 'live',
            quantity: qty,
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => null);
          const code = data?.code || data?.error?.code;

          if (res.status === 402 || code === 'INSUFFICIENT_THREADS') {
            // Not an error — a top-up moment. Show the ember row, keep the
            // selection, and park the send so a purchase can resume it.
            const bal = Number(data?.balance ?? data?.error?.balance);
            if (Number.isFinite(bal)) setBalance(bal);
            else await refreshBalance();
            setSelected(gift.id);
            setQuantity(qty);
            writePending({ streamId, giftType: gift.id, quantity: qty, at: Date.now(), armed: false });
            setSending(false);
            return false;
          }
          if (res.status === 403 && code === 'PLUS_REQUIRED') {
            setSending(false);
            openPlusPaywall('halo');
            return false;
          }
          if (res.status === 400 && code === 'SELF_GIFT') {
            setSending(false);
            setToast("You can't gift yourself");
            return false;
          }
          throw new Error(data?.error?.message || data?.message || 'Failed to send gift');
        }

        const ok = await res.json().catch(() => null);
        if (ok?.balance != null) setBalance(ok.balance);
        else refreshBalance();
        writePending(null);

        // The gift broadcast is emitted server-side from POST /api/threads/gift
        // (threads.ts) to everyone in the room — no client socket needed here.

        track('gift_sent', { streamId, giftType: gift.id, threads: gift.cost * qty, quantity: qty });
        haptic(qty > 1 || combo >= 4 ? 'heavy' : combo >= 1 ? 'medium' : 'light');
        setCombo((c) => c + 1);
        setBursts((b) => [...b.slice(-4), Date.now()]);
        if (comboTimerRef.current) clearTimeout(comboTimerRef.current);
        comboEndRef.current = Date.now() + COMBO_WINDOW_MS;
        setComboLeft(COMBO_WINDOW_MS);
        comboTimerRef.current = setTimeout(() => setCombo(0), COMBO_WINDOW_MS);
        // Fan-club progress moves with every send
        refreshClub();
        return true;
      } catch (err: any) {
        setError(err.message || 'Failed to send gift');
        return false;
      } finally {
        setSending(false);
      }
    },
    [selected, quantity, streamId, combo, refreshClub, refreshBalance]
  );

  /**
   * Resume a parked send. Threads land asynchronously (Stripe redirect, Apple
   * receipt sync), so poll the balance for 20 s before giving up — the fan
   * never has to re-pick the gift they already chose.
   */
  const resumePending = useCallback(async () => {
    const pending = readPending();
    if (!pending || pending.streamId !== streamId) return;
    const gift = GIFTS_BY_COST.find((g) => g.id === pending.giftType);
    if (!gift) { writePending(null); return; }

    setSelected(pending.giftType);
    setQuantity(pending.quantity);
    // Parked, not armed: bring the selection back and let them decide.
    if (!pending.armed) { refreshBalance(); return; }
    const need = gift.cost * pending.quantity;

    for (let i = 0; i < 10; i++) {
      const bal = await refreshBalance();
      if (bal != null && bal >= need) {
        await sendGift({ giftType: pending.giftType, quantity: pending.quantity });
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }, [streamId, refreshBalance, sendGift]);

  // A purchase can complete three ways — a Stripe return (page reload), an IAP
  // sync, or the modal's own callback. All three land here.
  useEffect(() => {
    resumePending();
    const onPurchased = () => { resumePending(); };
    window.addEventListener('bwm:purchase-completed', onPurchased);
    return () => window.removeEventListener('bwm:purchase-completed', onPurchased);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamId]);

  // Combo drain — a real countdown, not urgency theatre.
  useEffect(() => {
    if (combo === 0) { setComboLeft(0); return; }
    const t = setInterval(() => {
      setComboLeft(Math.max(0, comboEndRef.current - Date.now()));
    }, 100);
    return () => clearInterval(t);
  }, [combo]);

  // Changing gifts ends the combo run — changing the MULTIPLIER never does.
  useEffect(() => { setCombo(0); }, [selected]);
  // Reveal readiness: manifest when the sheet opens, the model the moment a
  // tile is picked — so the 3D reveal is instant when the send lands.
  useEffect(() => { preloadGiftManifest(); }, []);
  useEffect(() => { if (selected) preloadGiftModel(selected); }, [selected]);
  useEffect(() => { setPackChoice(0); }, [selected, quantity]);
  useEffect(() => () => { if (comboTimerRef.current) clearTimeout(comboTimerRef.current); }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // The room's pool strip taps through to the ring, not to the gift grid.
  useEffect(() => {
    function onOpen(e: Event) {
      const detail = (e as CustomEvent).detail as { streamId?: string } | undefined;
      if (detail?.streamId && detail.streamId !== streamId) return;
      setPoolOpener(false);
      setPoolSheet(true);
    }
    window.addEventListener('bwm:club-pool-open', onOpen);
    return () => window.removeEventListener('bwm:club-pool-open', onOpen);
  }, [streamId]);

  // Keep the chip's countdown honest while a pool is running.
  useEffect(() => {
    if (!pool) { setPoolClock(0); return; }
    setPoolClock(poolTimeLeft(pool));
    const t = setInterval(() => setPoolClock(poolTimeLeft(pool)), 500);
    return () => clearInterval(t);
  }, [pool]);

  const notePrompt = useCallback(
    (source: string) => {
      if (promptsSeenRef.current.has(source)) return;
      promptsSeenRef.current.add(source);
      trackPlusPromptShown(source, { streamId, surface: 'gift_panel' });
    },
    [streamId]
  );

  // Report each in-room Plus line the first time it is actually on screen.
  useEffect(() => {
    if (!plus && plusOffered) notePrompt('balance');
  }, [plus, plusOffered, notePrompt]);
  useEffect(() => {
    if (!plus && plusOffered && !club?.member && (club?.giftCount ?? 0) >= 3) {
      notePrompt('fanclub');
    }
  }, [plus, plusOffered, club, notePrompt]);

  function pickGift(gift: GiftDef) {
    if (gift.plusOnly && !plus) {
      haptic('light');
      openPlusPaywall('halo');
      return;
    }
    haptic('light');
    setSelected(gift.id);
  }

  function startLongPress(gift: GiftDef) {
    longPressFiredRef.current = false;
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      if (gift.plusOnly && !plus) { openPlusPaywall('halo'); return; }
      // Hold = repeat. The tap path still exists for anyone who can't hold.
      setSelected(gift.id);
      setQuantity(10);
      haptic('medium');
    }, LONG_PRESS_MS);
  }

  function endLongPress(gift: GiftDef) {
    if (longPressRef.current) clearTimeout(longPressRef.current);
    if (longPressFiredRef.current) { longPressFiredRef.current = false; return; }
    pickGift(gift);
  }

  /** The fused CTA: buy exactly enough, then send what they already picked. */
  async function buyAndSend() {
    if (!selectedGift || !fusedPack) return;
    writePending({ streamId, giftType: selectedGift.id, quantity, at: Date.now(), armed: true });
    track('paywall_viewed', { surface: 'gift_topup', streamId, packId: fusedPack.id });
    setShowBuy(true);
  }

  const sendSuffix =
    quantity > 1 ? ` ×${quantity}` : combo > 0 ? ` ×${combo + 1}` : '';
  const doubleOn = !!doubleImpact?.active;

  return (
    <div className="space-y-3 relative">
      {/* Floating send bursts — feedback without ever blocking the next send */}
      <AnimatePresence>
        {selectedGift && !reduceMotion && bursts.map((id) => (
          <motion.div
            key={id}
            initial={{ opacity: 1, y: 0, scale: 1 }}
            animate={{ opacity: 0, y: -70, scale: 1.5 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1, ease: 'easeOut' }}
            className="absolute bottom-16 left-1/2 -translate-x-1/2 text-3xl pointer-events-none z-10"
          >
            {selectedGift.emoji}
          </motion.div>
        ))}
      </AnimatePresence>

      {/* ─── Context + balance ─── */}
      <div className="flex items-center justify-between gap-3">
        <p className="text-tertiary text-[11px] font-semibold truncate min-w-0">
          {creatorName ? `to ${creatorName}` : 'Send it to the room'}
          {streamTitle ? <span className="text-white/35"> · {streamTitle}</span> : null}
        </p>
        <div className="flex items-center gap-1.5 shrink-0">
          {plus && plusData.dropRemaining > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-gold-400/40 bg-gold-400/10 px-2 py-1 text-[11px] font-bold text-gold-300">
              <PlusBadge size="sm" /> {plusData.dropRemaining} drop left
            </span>
          )}
          {!plus && plusOffered && (
            <button
              onClick={() => openPlusPaywall('balance')}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-gold-400/30 px-2.5 text-[11px] font-bold text-gold-300"
            >
              <PlusBadge size="sm" /> Plus · 500/mo
            </button>
          )}
          <button
            onClick={() => setShowBuy(true)}
            aria-label="Buy threads"
            className="flex min-h-[44px] items-center gap-2 rounded-full bg-white/[0.06] border border-white/10 pl-3 pr-1.5"
          >
            <span className="text-gold-300 text-[15px] font-extrabold tabular-nums">
              {balance !== null ? balance.toLocaleString() : '—'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gold-400/20 text-gold-200">
              <PlusIcon className="h-4 w-4" />
            </span>
          </button>
        </div>
      </div>

      {/* ─── Short of threads — an offer, never an error ─── */}
      <AnimatePresence>
        {short > 0 && selectedGift && fusedPack && (
          <motion.div
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-2xl border border-brand-500/45 bg-brand-500/[0.09] px-3.5 py-3"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-brand-400 text-sm font-extrabold">{short.toLocaleString()} short</span>
              <span className="text-white text-[13px] font-bold truncate">
                for one more {selectedGift.label}
              </span>
            </div>
            <p className="text-tertiary text-[11px] mt-0.5">
              You stay in the room — the combo keeps going.
            </p>
            <div className="mt-2.5 flex gap-2">
              {coveringPacks.map((p, i) => (
                <button
                  key={p.id}
                  onClick={() => { setPackChoice(i); haptic('light'); }}
                  className={`flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-full border px-3 text-[13px] font-bold transition-colors ${
                    packChoice === i
                      ? 'border-gold-400/70 bg-gold-400/20 text-gold-200'
                      : 'border-white/10 bg-white/[0.04] text-primary'
                  }`}
                >
                  <span className="tabular-nums">{p.coins.toLocaleString()}</span>
                  <span className="text-white/35">·</span>
                  <span className="text-tertiary">{p.priceLabel}</span>
                  {p.bonusLabel && <span className="text-accent-green text-[11px]">{p.bonusLabel}</span>}
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── The ladder — eight gifts, price ascending ─── */}
      <div className="grid grid-cols-4 gap-2">
        {gifts.map((gift) => {
          const locked = !!gift.plusOnly && !plus;
          const isSelected = selected === gift.id;
          return (
            <motion.button
              key={gift.id}
              whileTap={reduceMotion ? undefined : { scale: 0.93 }}
              onPointerDown={() => startLongPress(gift)}
              onPointerUp={() => endLongPress(gift)}
              onPointerLeave={() => { if (longPressRef.current) clearTimeout(longPressRef.current); }}
              onContextMenu={(e) => e.preventDefault()}
              aria-label={
                locked
                  ? `${gift.label}, ${gift.cost} threads — Be With Me Plus members only`
                  : `${gift.label}, ${gift.cost} threads, about ${approxFanUsd(gift.cost)}`
              }
              className={`relative min-h-[82px] rounded-2xl border px-1 pb-2 pt-3 text-center transition-colors no-select ${
                gift.plusOnly
                  ? isSelected
                    ? 'border-gold-400/80 bg-gold-400/[0.14] shadow-gold-sm'
                    : 'border-gold-400/35 bg-gold-400/[0.06]'
                  : isSelected
                    ? 'border-white/25 bg-white/[0.08] shadow-glow-sm'
                    : 'border-white/[0.06] bg-white/[0.03]'
              } ${locked ? 'opacity-[0.55]' : ''}`}
            >
              {/* Plus tag rides the top edge of the Halo tile */}
              {gift.plusOnly && (
                <span className="absolute -top-2 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-gold-400/60 bg-charcoal px-2 py-0.5 text-[11px] font-extrabold leading-none text-gold-300">
                  {locked ? <Lock className="h-2.5 w-2.5" aria-hidden /> : <PlusBadge size="sm" />}
                  Plus
                </span>
              )}
              {/* ×N on the tile that's running a combo */}
              {isSelected && combo > 0 && (
                <span className="absolute -top-2 -right-1.5 rounded-full bg-brand-500 px-1.5 py-0.5 text-[11px] font-extrabold leading-none text-white">
                  ×{combo}
                </span>
              )}
              {/* idle gold sheen on the chosen tile — the one place the panel glints */}
              {isSelected && !locked && (
                <span aria-hidden className="tile-sheen pointer-events-none absolute inset-0 rounded-2xl" />
              )}
              <span className="relative block">
                <GiftArt gift={gift} size={40} />
              </span>
              <span className="mt-1.5 block text-[13px] font-bold text-white">{gift.label}</span>
              <span className="mt-0.5 block text-[13px] font-extrabold tabular-nums text-gold-300">
                {gift.cost.toLocaleString()}
              </span>
              <span className="mt-px block text-[11px] text-tertiary">
                {locked ? `$${(plusData.priceCents / 100).toFixed(2)}/mo` : approxFanUsd(gift.cost)}
              </span>
            </motion.button>
          );
        })}
      </div>

      {/* ─── Multiples ─── */}
      <div className="flex items-center gap-2">
        {QUANTITIES.map((q) => (
          <button
            key={q}
            onClick={() => { setQuantity(q); haptic('light'); }}
            aria-pressed={quantity === q}
            className={`min-h-[44px] rounded-full border px-4 text-[13px] font-bold transition-colors ${
              quantity === q
                ? 'border-gold-400/70 bg-gold-400/15 text-gold-200'
                : 'border-white/10 bg-white/[0.03] text-tertiary'
            }`}
          >
            ×{q}
          </button>
        ))}
        <p className="text-[11px] text-white/35 flex-1 text-right">or hold any gift to repeat</p>
      </div>

      {/* Error — inline under the grid, never a toast over the video */}
      {error && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="text-live text-xs text-center bg-live/10 rounded-xl py-2"
        >
          {error}
        </motion.p>
      )}
      {toast && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          role="status"
          className="text-center text-[13px] font-semibold text-primary bg-white/[0.06] rounded-xl py-2"
        >
          {toast}
        </motion.p>
      )}

      {/* ─── Send ─── */}
      <motion.button
        whileTap={reduceMotion ? undefined : { scale: 0.96 }}
        onClick={() => (short > 0 ? buyAndSend() : sendGift())}
        disabled={!selectedGift || sending}
        className={`w-full min-h-[52px] rounded-2xl px-4 text-sm font-extrabold flex items-center justify-center gap-2 transition-all ${
          !selectedGift
            ? 'bg-white/5 text-gray-600 cursor-not-allowed'
            : short > 0
              ? 'btn-couture'
              : combo > 0
                ? 'gradient-celebration text-white shadow-glow-lg'
                : 'btn-couture'
        }`}
      >
        {!selectedGift ? (
          'Pick a gift'
        ) : sending ? (
          <span className="h-5 w-5 rounded-full border-2 border-current border-t-transparent animate-spin" />
        ) : short > 0 && fusedPack ? (
          <>
            <span className="text-lg leading-none" aria-hidden>{selectedGift.emoji}</span>
            Add {fusedPack.coins.toLocaleString()} &amp; send{sendSuffix}
            <span className="opacity-60">· {fusedPack.priceLabel}</span>
          </>
        ) : combo > 0 ? (
          <>
            <span className="text-lg leading-none" aria-hidden>{selectedGift.emoji}</span>
            Send again ×{combo + 1}
            {combo >= 4 && <span aria-hidden>🔥</span>}
          </>
        ) : (
          <>
            <span className="text-lg leading-none" aria-hidden>{selectedGift.emoji}</span>
            Send {selectedGift.label}
            {quantity > 1 ? ` ×${quantity}` : ''} · {lineCost.toLocaleString()}
          </>
        )}
      </motion.button>

      {/* Double Impact sub-line — only inside the creator's declared hour */}
      {doubleOn && selectedGift && (
        plus ? (
          <p className="text-center text-[11px] font-semibold text-gold-300">
            Counts ×2 on tonight&apos;s goal{doubleImpact?.label ? ` · ${doubleImpact.label}` : ''}
          </p>
        ) : plusOffered ? (
          <button
            onClick={() => openPlusPaywall('double_impact')}
            className="block w-full min-h-[44px] text-center text-[11px] font-semibold text-tertiary"
          >
            Plus members&apos; gifts count ×2 tonight
          </button>
        ) : null
      )}

      {/* Combo drain — the window you're racing, shown honestly */}
      {combo > 0 && (
        <div className="-mt-1">
          <div className="flex items-center justify-between text-[11px] font-bold">
            <span className="text-brand-400">Combo ×{combo}</span>
            <span className="text-tertiary tabular-nums">{(comboLeft / 1000).toFixed(1)}s</span>
          </div>
          <div className="mt-1 h-1 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full gradient-celebration"
              style={{
                width: `${Math.round((comboLeft / COMBO_WINDOW_MS) * 100)}%`,
                transition: reduceMotion ? 'none' : 'width 120ms linear',
              }}
            />
          </div>
        </div>
      )}

      {/* ─── Club pool — the club's one big gift, together ───
          Members get the chip row; a non-member only sees it while a pool is
          actually running, and it opens the ring read-only with the join line. */}
      {poolsAvailable === true && (club?.member || (pool && (club?.eligible || (club?.giftCount ?? 0) > 0))) && (
        <div className="flex items-center gap-2">
          {pool ? (
            <button
              onClick={() => { haptic('light'); setPoolSheet(true); }}
              aria-label={`Club pool for a ${getGift(pool.giftType).label}, ${pool.raised} of ${pool.target} threads, ${Math.round(
                poolClock / 1000,
              )} seconds left`}
              className="flex min-h-[44px] flex-1 items-center gap-2 rounded-full border border-gold-400/45 bg-gold-400/[0.08] px-3 text-left"
            >
              <span className="text-[12px] font-bold text-gold-200">⚡ Club pool</span>
              <span className="text-white/30" aria-hidden>·</span>
              <span className="text-[12px] font-semibold text-secondary">{getGift(pool.giftType).label}</span>
              <span className="text-[12px] font-extrabold tabular-nums text-gold-300">
                {pool.raised.toLocaleString()}/{pool.target.toLocaleString()}
              </span>
              <span className="ml-auto text-[12px] font-extrabold tabular-nums text-brand-400">
                {formatPoolClock(poolClock)}
              </span>
              <span className="rounded-full bg-gold-400/15 px-2 py-0.5 text-[11px] font-extrabold text-gold-200">
                {club?.member ? 'Chip in' : 'Watch'}
              </span>
            </button>
          ) : club?.member ? (
            <button
              onClick={() => { haptic('light'); setPoolOpener(true); }}
              className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-full border border-gold-400/35 bg-white/[0.03] text-[12px] font-bold text-gold-300"
            >
              ⚡ Start a club pool — raise a Crown together
            </button>
          ) : null}
        </div>
      )}

      {/* ─── Fan club — coordinated gifting starts here ─── */}
      {club && !club.member && (club.eligible || club.giftCount > 0) && (
        <div className="rounded-2xl bg-brand-500/[0.08] border border-brand-400/25 px-3.5 py-3">
          {club.eligible ? (
            <button
              onClick={joinClub}
              disabled={joiningClub}
              className="w-full min-h-[44px] rounded-full bg-brand-500/20 border border-brand-400/50 text-brand-200 text-[13px] font-bold flex items-center justify-center gap-1.5 no-select disabled:opacity-50"
            >
              ⚡ {joiningClub ? 'Joining…' : `Join the fan club${club.count ? ` · ${club.count} member${club.count === 1 ? '' : 's'}` : ''}`}
            </button>
          ) : (
            <p className="text-tertiary text-[11px] text-center font-semibold">
              ⚡ {club.threshold - club.giftCount} more gift{club.threshold - club.giftCount === 1 ? '' : 's'} unlocks the fan club — badge + member list
            </p>
          )}
          {/* One line, once they're a regular here — never before. */}
          {!plus && plusOffered && club.giftCount >= 3 && (
            <button
              onClick={() => openPlusPaywall('fanclub')}
              className="mt-2 w-full min-h-[44px] text-[11px] font-semibold text-gold-300"
            >
              Plus members walk in gold and send Halos — $
              {(plusData.priceCents / 100).toFixed(2)}/mo
            </button>
          )}
        </div>
      )}
      {club?.member && (
        <p className="text-brand-300 text-[11px] text-center font-bold">
          ⚡ Fan club member — your gifts rep the club
        </p>
      )}

      {/* ─── Club pool sheets ─── A shortfall hands straight back to the same
          top-up modal the gift grid uses, so one purchase path serves both. */}
      <ClubPoolOpener
        open={poolOpener}
        onClose={() => setPoolOpener(false)}
        streamId={streamId}
        creatorName={creatorName}
        plus={plus}
        plusOffered={plusOffered}
        onPlusNeeded={() => { setPoolOpener(false); openPlusPaywall('halo'); }}
        onOpened={() => setPoolSheet(true)}
      />
      <ClubPoolSheet
        open={poolSheet}
        onClose={() => setPoolSheet(false)}
        streamId={streamId}
        creatorName={creatorName}
        member={!!club?.member}
        eligible={!!club?.eligible}
        onJoinClub={joinClub}
        joiningClub={joiningClub}
        balance={balance}
        onBalance={(b) => setBalance(b)}
        onShort={() => setShowBuy(true)}
      />

      <BuyCoinsModal
        open={showBuy}
        onClose={() => setShowBuy(false)}
        currentBalance={balance || 0}
        onPurchased={(newBal) => {
          setBalance(newBal);
          resumePending();
        }}
      />
    </div>
  );
}
