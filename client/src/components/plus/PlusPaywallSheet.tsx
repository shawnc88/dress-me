/**
 * PlusPaywallSheet — the one Plus purchase surface in the app.
 *
 * Mounted once in `_app.tsx`; any surface anywhere opens it with
 * `openPlusPaywall(source)` from lib/plus. The `source` changes exactly one
 * line of copy (the context line) and the analytics, nothing else — a paywall
 * that rearranges itself per entry point is a paywall nobody can read twice.
 *
 * Shape, top to bottom: grabber → eyebrow + wordmark + close → context line →
 * the tagline as the H2 → the arithmetic → four perk tiles → the also-line →
 * gold CTA → honest terms → Terms · Privacy · Restore.
 *
 * Deliberately NOT here: tier cards, a checkmark list, a countdown, a
 * strikethrough price, a "best value" sticker. The arithmetic does the selling
 * ($7.99 buys the $4.99 pack of Threads and everything else is on top), and
 * the four tiles show the things money can't otherwise buy.
 *
 * Rails: web/Android → Stripe Checkout. iOS → StoreKit only, price read from
 * `displayPrice`, Restore present, auto-renew paragraph present, Terms and
 * Privacy as in-app routes, no external payment links anywhere (Guidelines
 * 3.1.1 / 3.1.2). If StoreKit has no `bwm_plus_monthly` yet, the sheet says
 * so plainly and renders no purchase button at all.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useRouter } from 'next/router';
import { X, Loader2, AlertTriangle, RotateCcw, ArrowRight } from 'lucide-react';
import { usePlus, invalidatePlus, type PlusSource } from '@/lib/plus';
import { plusPromptUsedThisSession } from '@/lib/plusUpsell';
import { trackPlusPaywallViewed, trackPlusPromptShown, track } from '@/lib/analytics';
import { shouldUseAppleIAP } from '@/utils/platform';
import { haptic } from '@/utils/native';
import PlusBadge from '@/components/plus/PlusBadge';
import { PlusWordmark, HaloGlyph, ComboGlyph, PinGlyph } from '@/components/plus/PlusGlyphs';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** One line, keyed to where they came from. Empty = the H2 leads. */
const CONTEXT: Record<PlusSource, string> = {
  halo: "You tapped the Halo — it's a Plus gift.",
  balance: 'Out of Threads mid-combo? Plus drops 500 on you every month.',
  fanclub: "Three gifts tonight. You're exactly who Plus is for.",
  entrance: 'That gold walk-in is Plus.',
  replay: 'Replays from the last 14 days are a Plus thing.',
  double_impact: 'Plus gifts count double during a Double Impact hour.',
  profile: '',
  manual: '',
};

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function PlusPaywallSheet({
  isOpen,
  source = 'manual',
  onClose,
}: {
  isOpen: boolean;
  source?: PlusSource;
  onClose: () => void;
}) {
  const router = useRouter();
  const { plus, data, refresh } = usePlus();
  const useAppleIAP = shouldUseAppleIAP();

  const [working, setWorking] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // iOS price: null = still asking StoreKit, '' = product doesn't exist yet.
  const [applePrice, setApplePrice] = useState<string | null>(null);

  const ctaRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusTo = useRef<Element | null>(null);

  // ─── Open: analytics, focus, iOS price ───
  useEffect(() => {
    if (!isOpen) return;

    returnFocusTo.current = typeof document !== 'undefined' ? document.activeElement : null;
    setError(null);
    setRestoreResult(null);

    trackPlusPaywallViewed(source);
    // maybePrompt() already counted the surfaces it gated; only the opens it
    // didn't gate (a deliberate tap) still need counting.
    if (!plusPromptUsedThisSession(source)) trackPlusPromptShown(source);

    if (useAppleIAP) {
      let alive = true;
      setApplePrice(null);
      import('@/services/iap')
        .then(async (iap) => {
          const ok = await iap.ensurePlusProductLoaded();
          if (!alive) return;
          setApplePrice(ok ? iap.getPlusProduct()?.displayPrice || '' : '');
        })
        .catch(() => { if (alive) setApplePrice(''); });
      return () => { alive = false; };
    }
  }, [isOpen, source, useAppleIAP]);

  // Escape closes, and focus returns to whatever opened the sheet.
  useEffect(() => {
    if (!isOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => ctaRef.current?.focus(), 420);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(t);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) return;
    const el = returnFocusTo.current as HTMLElement | null;
    if (el && typeof el.focus === 'function') el.focus();
  }, [isOpen]);

  // ─── Join ───
  const join = useCallback(async () => {
    if (working) return;
    haptic('medium');
    setWorking(true);
    setError(null);

    // iOS: StoreKit, and never a fall-through to Stripe from a native build.
    if (useAppleIAP) {
      try {
        const iap = await import('@/services/iap');
        const result = await iap.purchasePlus();
        if (result.status === 'success') {
          haptic('success');
          track('purchase_completed', { rail: 'apple', kind: 'plus', source });
          invalidatePlus();
          await refresh();
          onClose();
        } else if (result.status === 'pending') {
          setError("Purchase is pending approval. You'll get Plus once it's approved.");
        } else if (result.status !== 'cancelled') {
          setError('That purchase didn’t go through. Try again in a moment.');
        }
      } catch (err: any) {
        setError(err?.message || "Couldn't reach the App Store for Plus. Check your connection and try again.");
      }
      setWorking(false);
      return;
    }

    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/auth/login');
        setWorking(false);
        return;
      }
      const res = await fetch(`${API_URL}/api/plus/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ interval: 'month', source }),
      });
      const payload = await res.json().catch(() => ({} as any));
      if (!res.ok) {
        setError(
          payload?.error?.code === 'PLUS_SALES_DISABLED'
            ? "Plus isn't on sale right now. Nothing has changed about your Threads."
            : payload?.error?.message || "Checkout didn't open. Try again in a moment.",
        );
      } else if (payload?.url) {
        window.location.href = payload.url;
        return; // leaving the page — keep the spinner
      } else {
        setError("Checkout didn't open. Try again in a moment.");
      }
    } catch {
      setError("Checkout didn't open. Check your connection and try again.");
    }
    setWorking(false);
  }, [working, useAppleIAP, source, refresh, onClose, router]);

  // ─── Restore ───
  const restore = useCallback(async () => {
    if (restoring) return;
    setRestoring(true);
    setRestoreResult(null);
    setError(null);
    try {
      if (useAppleIAP) {
        const iap = await import('@/services/iap');
        const found = await iap.restorePlus();
        invalidatePlus();
        await refresh();
        setRestoreResult(found ? "Restored — you're Plus." : 'No Plus purchase found on this Apple ID.');
      } else {
        invalidatePlus();
        await refresh();
        setRestoreResult('Membership re-checked.');
      }
    } catch (err: any) {
      setError(err?.message || "Couldn't reach the store. Try again in a moment.");
    }
    setRestoring(false);
  }, [restoring, useAppleIAP, refresh]);

  // iOS with no approved product = no purchase path at all.
  const applePending = useAppleIAP && applePrice === null;
  const appleMissing = useAppleIAP && applePrice === '';
  const priceLabel = useAppleIAP ? applePrice || '' : usd(data.priceCents || 799);
  const canBuy = !plus && data.salesEnabled && !appleMissing;
  const context = CONTEXT[source] || '';

  const renewsOn = data.currentPeriodEnd
    ? new Date(data.currentPeriodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : null;

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-md"
            aria-hidden
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Be With Me Plus"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            className="fixed bottom-0 left-0 right-0 z-[81] max-h-[92vh] overflow-y-auto rounded-t-[28px] celebration-canvas grain border-t border-white/10 shadow-couture surface-cinema"
          >
            {/* gold crest on the top edge */}
            <div
              className="pointer-events-none absolute top-0 left-0 right-0 h-px opacity-75"
              style={{ background: 'linear-gradient(90deg, transparent, #FFD98E 30%, #F5C044 50%, #FF6A3D 75%, transparent)' }}
              aria-hidden
            />

            <div className="relative flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            <div
              className="relative px-5 md:max-w-xl md:mx-auto"
              /* .safe-area-pb would override a pb-* utility outright, so the
                 inset is folded into one padding-bottom instead. */
              style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 28px)' }}
            >
              {/* Header */}
              <div className="flex items-start justify-between mt-3.5 gap-3">
                <PlusWordmark size={plus ? 50 : 84} />
                <button
                  onClick={onClose}
                  aria-label="Close"
                  className="tap -mr-1 flex items-center justify-center shrink-0"
                >
                  <span className="w-10 h-10 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center text-secondary">
                    <X className="w-[18px] h-[18px]" />
                  </span>
                </button>
              </div>

              {plus ? (
                /* ─── Already a member: a status card, never a second buy button ─── */
                <div className="mt-4">
                  <div className="rounded-3xl bg-white/[0.04] border border-white/10 px-4 py-3.5 flex items-center gap-3">
                    <PlusBadge size="lg" />
                    <div className="min-w-0">
                      <p className="text-white text-[15px] font-bold">You&apos;re Plus</p>
                      <p className="text-tertiary text-xs mt-0.5">
                        {data.cancelAtPeriodEnd && renewsOn
                          ? `Ends ${renewsOn}`
                          : renewsOn
                            ? `Renews ${renewsOn}`
                            : 'Active'}
                      </p>
                    </div>
                  </div>
                  <button
                    ref={ctaRef}
                    onClick={() => { onClose(); router.push('/settings/plus'); }}
                    className="glimmer overflow-hidden btn-couture w-full min-h-[52px] mt-4 text-base flex items-center justify-center gap-2 no-select"
                  >
                    Manage Plus
                    <ArrowRight className="w-5 h-5" />
                  </button>
                </div>
              ) : (
                <>
                  {context && (
                    <div className="flex items-center gap-2 -mt-1 text-[12px] text-tertiary">
                      <HaloGlyph size={18} />
                      <span>{context}</span>
                    </div>
                  )}

                  <h2 className="text-[22px] font-bold tracking-[-0.012em] leading-[1.15] text-white mt-4">
                    Be louder than everyone else.
                  </h2>

                  <p className="text-sm text-secondary mt-2 leading-relaxed">
                    <b className="text-gold-300 font-bold">500 Threads</b> land the second you join, then every
                    month — that&apos;s the $4.99 pack, and everything below is on top.
                  </p>

                  {/* Four perks. Tiles, not a checklist — and not controls, so
                      they get no hover affordance and no tab stop. */}
                  <ul className="grid grid-cols-4 gap-2 mt-4 list-none">
                    <PerkTile icon={<PlusBadge size="xl" />} label="Gold badge" sub="In every room" />
                    <PerkTile icon={<HaloGlyph size={28} />} label="Halo" sub="750 · Plus only" />
                    <PerkTile icon={<ComboGlyph size={26} />} label="Double Impact" sub="Gifts count ×2" />
                    <PerkTile icon={<PinGlyph size={26} />} label="Pin a message" sub="Once a day" />
                  </ul>

                  <p className="text-[12px] text-tertiary mt-2.5 leading-relaxed">
                    Plus a gold walk-in when you arrive, and 14 days of replays from creators you follow.
                  </p>

                  {error && (
                    <div className="mt-4 flex items-start gap-2.5 rounded-2xl bg-live/10 border border-live/25 px-3.5 py-3">
                      <AlertTriangle className="w-4 h-4 text-live mt-px shrink-0" />
                      <p className="text-[12px] text-white/85 leading-relaxed flex-1">{error}</p>
                      <button onClick={() => setError(null)} className="text-[11px] text-tertiary underline shrink-0 min-h-[20px]">
                        Dismiss
                      </button>
                    </div>
                  )}

                  {/* CTA */}
                  {appleMissing ? (
                    <p className="mt-4 rounded-2xl bg-white/[0.03] border border-white/[0.07] px-4 py-3.5 text-[13px] text-secondary text-center">
                      Plus is coming to the App Store soon.
                    </p>
                  ) : !data.salesEnabled ? (
                    <p className="mt-4 rounded-2xl bg-white/[0.03] border border-white/[0.07] px-4 py-3.5 text-[13px] text-secondary text-center">
                      Plus isn&apos;t on sale right now.
                    </p>
                  ) : (
                    <button
                      ref={ctaRef}
                      onClick={join}
                      disabled={working || applePending}
                      className="glimmer overflow-hidden btn-couture w-full min-h-[52px] mt-4 text-base font-extrabold flex items-center justify-center gap-2 no-select disabled:opacity-60"
                    >
                      {working ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Opening…
                        </>
                      ) : applePending ? (
                        <>
                          Join Plus ·{' '}
                          <span className="inline-block w-16 h-[1em] rounded-full bg-black/15 align-middle" aria-label="loading price" />
                        </>
                      ) : (
                        <>Join Plus · {priceLabel} / month</>
                      )}
                    </button>
                  )}

                  {/* Honest terms. The Apple paragraph is the same one
                      SubscribeTierSheet uses, verbatim (Guideline 3.1.2). */}
                  <p className="text-[11px] leading-relaxed text-tertiary mt-2.5">
                    {useAppleIAP
                      ? 'Payment will be charged to your Apple ID account at confirmation of purchase. Subscription automatically renews monthly unless canceled at least 24 hours before the end of the current period. Your account will be charged for renewal within 24 hours prior to the end of the current period. You can manage and cancel your subscriptions by going to your Apple ID Settings → Subscriptions after purchase. No refunds for partial billing periods.'
                      : `${priceLabel || '$7.99'} renews monthly. Cancel anytime and keep Plus through the month you've paid for. Each drop is about $2.38 of gifts to a creator — they keep 80%.`}
                  </p>

                  <div className="flex items-center gap-4 mt-2 text-[11px] text-tertiary">
                    <a href="/terms" className="underline underline-offset-2 min-h-[22px] inline-flex items-center">Terms</a>
                    <a href="/privacy" className="underline underline-offset-2 min-h-[22px] inline-flex items-center">Privacy</a>
                    <button
                      onClick={restore}
                      disabled={restoring}
                      className="underline underline-offset-2 inline-flex items-center gap-1.5 min-h-[22px] disabled:opacity-50"
                    >
                      {restoring ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                      Restore purchases
                    </button>
                  </div>

                  {restoreResult && (
                    <p className="mt-1.5 text-[11px] text-secondary">{restoreResult}</p>
                  )}
                </>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

/** A perk tile. Not a control: no tap target, no hover, no checkmark. */
function PerkTile({ icon, label, sub }: { icon: ReactNode; label: string; sub: string }) {
  return (
    <li className="relative rounded-[18px] px-2 pt-3 pb-2.5 min-h-[98px] overflow-hidden flex flex-col items-center gap-[7px] text-center bg-gradient-to-b from-white/[0.06] to-white/[0.02] border border-white/[0.08]">
      <span className="h-[30px] flex items-center justify-center">{icon}</span>
      <b className="text-[12px] font-bold leading-[1.15] min-h-[28px] flex items-center justify-center text-white">{label}</b>
      <small className="text-[11px] leading-[1.2] text-tertiary">{sub}</small>
    </li>
  );
}

export default PlusPaywallSheet;
