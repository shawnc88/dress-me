import { useState, useCallback, useRef, useEffect, useMemo, type RefObject } from 'react';
import { Check, ChevronLeft, Minus, Plus as PlusIcon, X } from 'lucide-react';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { GiftTurntable, ThrowToSend } from '@/components/touch';
import { postGift } from '@/lib/giftSend';
import { useSendGuard, type OnSend } from '@/lib/touch/useSendGuard';
import { haptic } from '@/utils/native';
import { track, trackPlusPromptShown } from '@/lib/analytics';
import { GIFTS_BY_COST, getGift, type GiftDef } from '@/lib/liveEffects/catalog';
import { approxFanUsd } from '@/lib/money';
import { usePlus, openPlusPaywall } from '@/lib/plus';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import PlusBadge from '@/components/plus/PlusBadge';
import { GiftArt } from '@/components/gift/GiftArt';
import { Row } from '@/components/ui/Row';
import { ROOM_FOOT } from '@/components/room/GiftMoment';
import { CURRENCY, currencyAmount } from '@/lib/currency';
import { firstName } from '@/lib/shows';
// Knows which gift pictures exist. Carries no three.js.
import { preloadGiftManifest } from '@/components/live-effects/glb';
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

/** Repeats by tapping stay as quick as they were. A throw keeps the guard's longer pause. */
const TAP_COOLDOWN_MS = 250;
const quoteFor = (g: GiftDef, quantity: number) => ({ giftId: g.id, label: g.label, quantity, total: g.cost * quantity });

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

/** The fan changed their mind: coins that arrive later must not send anything by themselves. */
const dropPending = () => writePending(null);

/** Under this height the row for turning and throwing would push gifts off the screen, so the gift turns in its own tile. */
const TIGHT_HEIGHT = 620;

/**
 * Does an armed send exist for this room? The room page calls this on mount so
 * a fan coming back from Stripe/StoreKit lands with the sheet already open and
 * the gift they picked already going out.
 */
export function hasArmedGift(streamId: string): boolean {
  const p = readPending();
  return !!p && p.streamId === streamId && p.armed;
}

interface GiftPanelProps {
  streamId: string;
  onClose: () => void;
  /** "Gifts for Amira". */
  creatorName?: string;
  streamTitle?: string;
  /** The creator's Double Impact window, when one is running right now. */
  doubleImpact?: { active: boolean; label?: string | null } | null;
  /** Fill the strip under the picture: its own close button, Send pinned at the foot. Else it sits in a sheet. */
  inline?: boolean;
  /** The picture above the tray. With it, the picked gift can be thrown onto it. */
  stageRef?: RefObject<HTMLElement>;
  canThrow?: boolean;
}

export function GiftPanel({ streamId, onClose, creatorName, doubleImpact, inline, stageRef, canThrow = false }: GiftPanelProps) {
  const { guard, view } = useSendGuard(streamId);
  const sending = !!view.pending;
  const [selected, setSelected] = useState<string | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  // The panel stays open after a send. Repeats inside a rolling window are
  // counted ("Sent ×3").
  const [combo, setCombo] = useState(0);
  const [sentAt, setSentAt] = useState(0);
  const comboTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [balance, setBalance] = useState<number | null>(null);
  const [showBuy, setShowBuy] = useState(false);
  // Closing the coin sheet without buying calls off "Add and send"; so does leaving with it open.
  const buying = useRef({ open: false, bought: false });
  buying.current.open = showBuy;
  useEffect(() => { const b = buying.current; return () => { if (b.open && !b.bought) dropPending(); }; }, []);
  const openBuy = (forGift = false) => {
    if (!forGift) dropPending();
    buying.current.bought = false;
    setShowBuy(true);
  };
  const { full } = useVisibleHeight();
  const tight = (full || window.innerHeight) < TIGHT_HEIGHT;
  const [packs, setPacks] = useState<Pack[]>(FALLBACK_PACKS);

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
   * The one send. Only the guard calls it, so the button, a throw and a
   * resumed purchase can never run two at once. It always settles, and says
   * `failed` only when the server refused.
   */
  const performSend = useCallback<OnSend>(async ({ attemptId, giftId, quantity: qty }) => {
    const gift = GIFTS_BY_COST.find((g) => g.id === giftId);
    if (!gift) return 'failed';
    setError('');
    setToast('');
    const token = localStorage.getItem('token');
    if (!token) { setError('Sign in to send a gift.'); return 'failed'; }

    // Parked, never armed: a reload in the middle of this brings the selection
    // back. The guard remembers the id, so sending it again is the same gift.
    const parked = { streamId, giftType: gift.id, quantity: qty, at: Date.now(), armed: false };
    writePending(parked);

    const { result, status, data } = await postGift({ streamId, giftType: gift.id, surface: 'live', quantity: qty, attemptId }, token);

    // The line dropped or the server broke mid-send: we can't know, so the panel says what to look at.
    if (result === 'unknown') { refreshBalance(); return result; }

    if (result === 'failed') {
      const code = data?.code || data?.error?.code;
      if (status === 402 || code === 'INSUFFICIENT_THREADS') {
        // Not an error — a top-up moment. Show the ember row, keep the
        // selection, and park the send so a purchase can resume it.
        const bal = Number(data?.balance ?? data?.error?.balance);
        if (Number.isFinite(bal)) setBalance(bal);
        else await refreshBalance();
        setSelected(gift.id);
        setQuantity(qty);
        writePending(parked);
        return result;
      }
      writePending(null);
      if (status === 403 && code === 'PLUS_REQUIRED') openPlusPaywall('halo');
      else if (status === 400 && code === 'SELF_GIFT') setToast("You can't gift yourself");
      else setError(data?.error?.message || data?.message || "The gift didn't send. Try again.");
      return result;
    }

    if (data?.balance != null) setBalance(data.balance);
    else refreshBalance();
    writePending(null);

    // The gift broadcast is emitted server-side from POST /api/threads/gift
    // (threads.ts) to everyone in the room — no client socket needed here.

    // An earlier try had gone through after all. Nothing new was sent or charged, so never say "Sent".
    if (data?.duplicate) {
      setToast(`Your ${gift.label}${qty > 1 ? ` ×${qty}` : ''} had already gone through, and you paid once. Tap Send for another.`);
      return result;
    }

    track('gift_sent', { streamId, giftType: gift.id, threads: gift.cost * qty, quantity: qty });
    haptic(qty > 1 || combo >= 4 ? 'heavy' : combo >= 1 ? 'medium' : 'light');
    setCombo((c) => c + 1);
    setSentAt(Date.now());
    if (comboTimerRef.current) clearTimeout(comboTimerRef.current);
    comboTimerRef.current = setTimeout(() => setCombo(0), COMBO_WINDOW_MS);
    // Fan-club progress moves with every send
    refreshClub();
    return result;
  }, [streamId, combo, refreshClub, refreshBalance]);

  const sendGift = () => {
    if (selectedGift) guard.run(quoteFor(selectedGift, quantity), performSend, undefined, TAP_COOLDOWN_MS);
  };

  /**
   * Resume a parked send. Threads land asynchronously (Stripe redirect, Apple
   * receipt sync), so poll the balance for 20 s before giving up — the fan
   * never has to re-pick the gift they already chose.
   */
  const performRef = useRef(performSend);
  performRef.current = performSend;
  const resumePending = useCallback(async () => {
    const pending = readPending();
    if (!pending || pending.streamId !== streamId) return;
    const gift = GIFTS_BY_COST.find((g) => g.id === pending.giftType);
    if (!gift) { writePending(null); return; }

    setSelected(pending.giftType);
    setQuantity(pending.quantity);
    const quote = quoteFor(gift, pending.quantity);
    // Parked, not armed: bring the selection back and let them decide.
    if (!pending.armed) { refreshBalance(); return; }

    for (let i = 0; i < 10; i++) {
      const bal = await refreshBalance();
      // A purchase can report itself more than once, and each report waits here.
      // Only the first to find it still armed may send: sending disarms it.
      const now = readPending();
      if (!now?.armed || now.at !== pending.at) return;
      if (bal != null && bal >= quote.total && guard.run(quote, performRef.current, undefined, TAP_COOLDOWN_MS)) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    // The coins never came. If they turn up later, sending is up to the fan.
    if (readPending()?.at === pending.at) dropPending();
  }, [streamId, refreshBalance, guard]);

  // A purchase can complete three ways — a Stripe return (page reload), an IAP
  // sync, or the modal's own callback. All three land here.
  useEffect(() => {
    resumePending();
    const onPurchased = () => { resumePending(); };
    window.addEventListener('bwm:purchase-completed', onPurchased);
    return () => window.removeEventListener('bwm:purchase-completed', onPurchased);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamId]);

  // Changing gifts ends the combo run — changing the MULTIPLIER never does.
  useEffect(() => { setCombo(0); }, [selected]);
  useEffect(() => { preloadGiftManifest(); }, []);
  useEffect(() => { setPackChoice(0); }, [selected, quantity]);
  useEffect(() => () => { if (comboTimerRef.current) clearTimeout(comboTimerRef.current); }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), Math.max(3200, toast.length * 80));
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
    dropPending();
    setSelected(gift.id);
  }

  function startLongPress(gift: GiftDef) {
    longPressFiredRef.current = false;
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      if (gift.plusOnly && !plus) { openPlusPaywall('halo'); return; }
      // Hold = repeat. The tap path still exists for anyone who can't hold.
      dropPending();
      setSelected(gift.id);
      setQuantity(10);
      haptic('medium');
    }, LONG_PRESS_MS);
  }

  function endLongPress() {
    if (longPressRef.current) clearTimeout(longPressRef.current);
  }

  // On click, never on finger-up: picking a gift can swap the grid for the
  // packs, and the click that follows would then choose whatever pack landed
  // under the finger.
  function tapGift(gift: GiftDef) {
    if (longPressFiredRef.current) { longPressFiredRef.current = false; return; }
    pickGift(gift);
  }

  /** The fused CTA: buy exactly enough, then send what they already picked. */
  async function buyAndSend() {
    if (!selectedGift || !fusedPack) return;
    writePending({ streamId, giftType: selectedGift.id, quantity, at: Date.now(), armed: true });
    track('paywall_viewed', { surface: 'gift_topup', streamId, packId: fusedPack.id });
    openBuy(true);
  }

  const doubleOn = !!doubleImpact?.active;

  // "Sent" for one second, then the button is itself again.
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (!sentAt) return;
    setJustSent(true);
    const t = setTimeout(() => setJustSent(false), 1000);
    return () => clearTimeout(t);
  }, [sentAt]);

  const first = creatorName ? firstName(creatorName) : '';
  const about = (threads: number) => approxFanUsd(threads).replace('≈', 'about ');
  const step = QUANTITIES.indexOf(quantity as (typeof QUANTITIES)[number]);
  const setStep = (d: 1 | -1) => {
    const next = QUANTITIES[step + d];
    if (next) { dropPending(); setQuantity(next); haptic('light'); }
  };
  const topUp = short > 0 && !!selectedGift && !!fusedPack;
  const what = selectedGift ? `${selectedGift.label}${quantity > 1 ? ` ×${quantity}` : ''}` : '';
  const poolShown = poolsAvailable === true && (club?.member || (pool && (club?.eligible || (club?.giftCount ?? 0) > 0)));
  const toClub = club ? club.threshold - club.giftCount : 0;

  return (
    <div className={inline ? 'flex min-h-0 flex-1 flex-col' : ''}>
      {/* ─── Who it is for, what you have ─── */}
      <div className={`flex flex-none items-center gap-2 ${inline ? 'pt-3' : ''}`}>
        <div className="min-w-0 flex-1">
          <h2 className="t-h2 truncate text-primary">{first ? `Gifts for ${first}` : 'Gifts'}</h2>
          <p className="min-h-[18px] text-label tabular-nums text-secondary" aria-live="polite">
            {balance !== null && `You have ${currencyAmount(balance)}`}
          </p>
        </div>
        <button type="button" onClick={() => openBuy()} aria-label={`Add ${CURRENCY.many}`} className="q-btn q-btn-sm q-btn-quiet flex-none">Add</button>
        {inline && (
          <button type="button" onClick={onClose} aria-label="Close gifts" className="top-action -mr-2.5 flex-none">
            <X aria-hidden className="h-6 w-6" strokeWidth={1.9} />
          </button>
        )}
      </div>

      <div className={inline ? 'scrollbar-hide -mx-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2 pt-1.5' : 'pt-2'}>
        {topUp ? (
          /* ─── Short: the packs that cover it, in the same place ─── */
          <div>
            <button type="button" onClick={() => { dropPending(); setSelected(null); }} className="flex min-h-[44px] items-center gap-1 text-body text-secondary active:opacity-60">
              <ChevronLeft aria-hidden className="-ml-1.5 h-5 w-5" strokeWidth={1.9} /> All gifts
            </button>
            <div className="flex items-center gap-3 pb-1">
              <GiftTurntable giftId={selectedGift!.id} label={selectedGift!.label} size={56} />
              <p className="t-name min-w-0 flex-1 text-primary">You need {currencyAmount(short)} more for {quantity > 1 ? what : `a ${selectedGift!.label}`}.</p>
            </div>
            <div role="radiogroup" aria-label={`Add ${CURRENCY.many}`}>
              {coveringPacks.map((p, i) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={fusedPack!.id === p.id}
                  onClick={() => { setPackChoice(i); haptic('light'); }}
                  className="flex min-h-[60px] w-full items-center gap-3 border-t border-hairline text-left first:border-t-0 active:opacity-60"
                >
                  <span aria-hidden className={`flex h-6 w-6 flex-none items-center justify-center rounded-full ${fusedPack!.id === p.id ? 'bg-gold-400 text-[color:var(--on-gold)]' : 'border-2 border-[rgb(var(--fg)/.4)]'}`}>
                    {fusedPack!.id === p.id && <Check className="h-4 w-4" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="t-name block tabular-nums text-primary">{currencyAmount(p.coins)}</span>
                    {p.bonusLabel && <span className="block text-label text-secondary">{p.bonusLabel.replace('+', '')} extra</span>}
                  </span>
                  <span className="t-name flex-none tabular-nums text-primary">{p.priceLabel}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {/* ─── The one they picked, to turn or throw. Send stays at the foot. Its room is
                kept from the start: if picking moved the grid, a second tap would land on another gift. ─── */}
            {stageRef && !tight && (
              <div className="flex items-center pb-1" style={{ height: 84 }}>
                {selectedGift ? <ThrowToSend
                  bare
                  size={80}
                  gift={{ id: selectedGift.id, label: selectedGift.label, unitCost: selectedGift.cost, quantity }}
                  currency={CURRENCY.many}
                  balance={balance ?? 0}
                  recipientId={streamId}
                  stageRef={stageRef}
                  enabled={canThrow && !(selectedGift.plusOnly && !plus)}
                  onSend={performSend}
                /> : <p className="text-body text-secondary">Pick a gift. You can turn it here.</p>}
              </div>
            )}
            {/* ─── The eight gifts, price ascending ─── */}
            <div role="group" aria-label="Choose a gift" className="grid grid-cols-4 gap-1">
              {gifts.map((gift) => {
                const locked = !!gift.plusOnly && !plus;
                const isSelected = selected === gift.id;
                const turns = tight && isSelected && !!stageRef;
                return (
                  <div key={gift.id} className="relative min-w-0">
                  <button
                    type="button"
                    onPointerDown={() => startLongPress(gift)}
                    onPointerUp={endLongPress}
                    onPointerLeave={endLongPress}
                    onPointerCancel={endLongPress}
                    onClick={() => tapGift(gift)}
                    onContextMenu={(e) => e.preventDefault()}
                    aria-pressed={isSelected}
                    aria-label={
                      locked
                        ? `${gift.label}, for Plus members`
                        : `${gift.label}, ${currencyAmount(gift.cost)}, ${about(gift.cost)}`
                    }
                    className={`flex w-full min-w-0 select-none flex-col items-center rounded-2xl px-1 pb-2 pt-1.5 text-center transition-opacity duration-[90ms] active:opacity-60 ${isSelected ? 'bg-ink-800' : ''}`}
                    style={{ boxShadow: isSelected ? 'inset 0 0 0 2px #F5C044' : undefined, touchAction: 'pan-y', WebkitTouchCallout: 'none' }}
                  >
                    <span className="block" style={{ opacity: turns ? 0 : 1 }}><GiftArt id={gift.id} size={56} /></span>
                    <span className="mt-1 block max-w-full truncate text-body font-[650] text-primary">{gift.label}</span>
                    <span className="block text-label tabular-nums text-secondary">{gift.plusOnly && locked ? 'Plus' : gift.cost.toLocaleString()}</span>
                  </button>
                  {turns && <div className="absolute inset-x-0 top-1.5 flex justify-center"><GiftTurntable giftId={gift.id} label={gift.label} size={56} /></div>}
                  </div>
                );
              })}
            </div>

            {/* ─── The rest, below the fold: club, Plus ─── */}
            <div className="mt-2">
            {doubleOn && (
              plus ? (
                <p className="pt-3 text-body text-secondary">Your gifts count double on the room goal right now.</p>
              ) : plusOffered ? (
                <Row title="Plus gifts count double right now" onClick={() => openPlusPaywall('double_impact')} />
              ) : null
            )}
            {poolShown && (pool ? (
              <Row
                title={`${getGift(pool.giftType).label} from the club`}
                detail={`${pool.raised.toLocaleString()} of ${currencyAmount(pool.target)}, ${formatPoolClock(poolClock)} left`}
                value={club?.member ? 'Chip in' : undefined}
                onClick={() => { haptic('light'); setPoolSheet(true); }}
              />
            ) : club?.member ? (
              <Row title="Start a club gift" detail="Everyone chips in for one big gift" onClick={() => { haptic('light'); setPoolOpener(true); }} />
            ) : null)}
            {club && !club.member && (club.eligible ? (
              <Row
                title={joiningClub ? 'Joining' : 'Join the fan club'}
                detail={club.count > 0 ? `${club.count} ${club.count === 1 ? 'member' : 'members'}` : undefined}
                onClick={joiningClub ? undefined : joinClub}
              />
            ) : club.giftCount > 0 && toClub > 0 ? (
              <p className="border-t border-hairline py-3 first:border-t-0 text-body text-secondary">{toClub} more {toClub === 1 ? 'gift' : 'gifts'} and you can join the fan club.</p>
            ) : null)}
            {!plus && plusOffered && (
              <Row
                leading={<PlusBadge size="lg" glow={false} />}
                title={`Plus, ${currencyAmount(500)} a month`}
                detail={`$${(plusData.priceCents / 100).toFixed(2)} a month, and you can send a Halo`}
                onClick={() => openPlusPaywall(!club?.member && (club?.giftCount ?? 0) >= 3 ? 'fanclub' : 'balance')}
              />
            )}
            {plus && plusData.dropRemaining > 0 && (
              <p className="border-t border-hairline py-3 first:border-t-0 text-body text-secondary">{currencyAmount(plusData.dropRemaining)} left from Plus this month.</p>
            )}
            </div>
          </>
        )}
      </div>

      {view.warning && !sending && (
        <div role="alert" className="flex flex-none items-center gap-2 text-body text-live">
          <p className="min-w-0 flex-1">We couldn&apos;t confirm your {view.warning.label}. Check what you have. Sending the same gift again won&apos;t charge you twice.</p>
          <button type="button" onClick={() => guard.dismiss()} aria-label="OK, hide this message" className="q-btn q-btn-sm q-btn-quiet flex-none">OK</button>
        </div>
      )}
      {(error || toast) && (
        <p role={error ? 'alert' : 'status'} className={`flex-none py-1.5 text-body ${error ? 'text-live' : 'text-secondary'}`}>{error || toast}</p>
      )}

      {/* ─── How many, and Send ─── */}
      <div
        className="flex flex-none items-start gap-2 pt-2"
        style={inline ? { height: ROOM_FOOT } : { paddingBottom: 4 }}
      >
        <div role="group" aria-label="How many" className="flex h-[52px] flex-none items-center rounded-full bg-ink-900">
          <button type="button" onClick={() => setStep(-1)} disabled={step <= 0} aria-label="Fewer" className="flex h-[52px] w-11 items-center justify-center rounded-full disabled:text-tertiary active:opacity-60">
            <Minus aria-hidden className="h-5 w-5" strokeWidth={2.2} />
          </button>
          <span aria-live="polite" className="t-name w-6 text-center tabular-nums">{quantity}</span>
          <button type="button" onClick={() => setStep(1)} disabled={step >= QUANTITIES.length - 1} aria-label="More" className="flex h-[52px] w-11 items-center justify-center rounded-full disabled:text-tertiary active:opacity-60">
            <PlusIcon aria-hidden className="h-5 w-5" strokeWidth={2.2} />
          </button>
        </div>
        <button
          type="button"
          onClick={() => (short > 0 ? buyAndSend() : sendGift())}
          disabled={!selectedGift || sending}
          aria-busy={sending || undefined}
          className="q-btn q-btn-lg q-btn-gold min-w-0 flex-1 !flex-col !gap-0 !px-3"
        >
          {!selectedGift ? 'Pick a gift' : sending ? 'Sending' : justSent && !topUp ? (
            <span aria-live="polite">Sent{combo > 1 ? ` ×${combo}` : ''}</span>
          ) : (
            <>
              <span className="block max-w-full truncate leading-5">{topUp ? `Add ${fusedPack!.coins.toLocaleString()} and send` : `Send ${what}`}</span>
              <span className="block max-w-full truncate text-label font-medium tabular-nums leading-4">
                {topUp ? `${fusedPack!.priceLabel} for ${currencyAmount(fusedPack!.coins)}` : `${currencyAmount(lineCost)}, ${about(lineCost)}`}
              </span>
            </>
          )}
        </button>
      </div>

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
        onShort={() => openBuy()}
        onRefreshBalance={refreshBalance}
      />

      <BuyCoinsModal
        open={showBuy}
        onClose={() => { if (!buying.current.bought) dropPending(); setShowBuy(false); }}
        currentBalance={balance || 0}
        packId={topUp ? fusedPack!.id : undefined}
        onPurchased={(newBal) => {
          buying.current.bought = true;
          setBalance(newBal);
          // Coins bought with plain Add send nothing and change nothing that is picked.
          if (readPending()?.armed) resumePending();
        }}
      />
    </div>
  );
}
