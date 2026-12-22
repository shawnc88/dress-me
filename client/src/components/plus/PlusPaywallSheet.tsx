/**
 * PlusPaywallSheet — the one Plus purchase surface in the app.
 *
 * Mounted once in `_app.tsx`; any surface anywhere opens it with
 * `openPlusPaywall(source)` from lib/plus. The `source` changes exactly one
 * line of copy (the context line) and the analytics, nothing else — a paywall
 * that rearranges itself per entry point is a paywall nobody can read twice.
 *
 * Shape, top to bottom: grabber, wordmark and close, context line, what it is,
 * four perks, one gold button, honest terms, Terms / Privacy / Restore.
 *
 * Deliberately NOT here: tier cards, a countdown, a strikethrough price, a
 * "best value" sticker.
 *
 * Rails: web/Android → Stripe Checkout. iOS → StoreKit only, price read from
 * `displayPrice`, Restore present, auto-renew paragraph present, Terms and
 * Privacy as in-app routes, no external payment links anywhere (Guidelines
 * 3.1.1 / 3.1.2). If StoreKit has no `bwm_plus_monthly` yet, the sheet says
 * so plainly and renders no purchase button at all.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { useRouter } from 'next/router';
import { X } from 'lucide-react';
import { goSignIn } from '@/lib/signIn';
import { CURRENCY, currencyAmount } from '@/lib/currency';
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
  halo: 'Halo is a gift only Plus members can send.',
  balance: `Plus gives you 500 ${CURRENCY.many} every month.`,
  fanclub: 'You send a lot of gifts. Plus gives you more to send.',
  entrance: 'The gold arrival comes with Plus.',
  replay: 'Older replays come with Plus.',
  double_impact: 'In a Double Impact hour, gifts from Plus members count twice.',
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

  const still = useReducedMotion();
  const ctaRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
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
      if (e.key === 'Tab' && panelRef.current) {
        const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled])'));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (!panelRef.current.contains(at) || (e.shiftKey && (at === first || at === panelRef.current))) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    }
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 300);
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
          setError("The purchase didn't go through. Try again.");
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
        goSignIn();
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
            ? "Plus isn't on sale right now. Your balance hasn't changed."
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
        setRestoreResult(found ? "Restored. You have Plus." : 'No Plus purchase found on this Apple ID.');
      } else {
        invalidatePlus();
        await refresh();
        setRestoreResult('Membership checked.');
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

  const away = still ? { opacity: 0 } : { y: '100%' };
  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 z-[80] bg-black/50"
            aria-hidden
          />

          <motion.div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Be With Me Plus"
            initial={away}
            animate={still ? { opacity: 1 } : { y: 0 }}
            exit={{ ...away, transition: { duration: still ? 0.12 : 0.2 } }}
            transition={{ duration: still ? 0.12 : 0.26, ease: [0.2, 0.8, 0.2, 1] }}
            className="fixed inset-x-0 bottom-0 z-[81] mx-auto max-h-[92dvh] max-w-[630px] overflow-y-auto overscroll-contain rounded-t-[20px] bg-ink-900 text-primary outline-none"
          >
            <div className="flex justify-center pb-1 pt-2.5"><span className="h-[5px] w-9 rounded-full bg-ink-600" /></div>

            <div className="px-4" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
              <div className="mt-2 flex items-start justify-between gap-3">
                <PlusWordmark size={plus ? 50 : 72} />
                <button type="button" onClick={onClose} aria-label="Close" className="top-action -mr-2.5 -mt-1.5 flex-none">
                  <X className="h-6 w-6" strokeWidth={1.9} />
                </button>
              </div>

              {plus ? (
                /* ─── Already a member: a status, never a second buy button ─── */
                <div className="mt-5">
                  <div className="flex items-center gap-3">
                    <PlusBadge size="lg" />
                    <div className="min-w-0">
                      <p className="t-name">You have Plus</p>
                      <p className="text-body text-secondary">
                        {data.cancelAtPeriodEnd && renewsOn ? `Ends ${renewsOn}` : renewsOn ? `Renews ${renewsOn}` : 'On'}
                      </p>
                    </div>
                  </div>
                  <button ref={ctaRef} type="button" onClick={() => { onClose(); router.push('/settings/plus'); }} className="q-btn q-btn-gold q-btn-lg mt-5 w-full">
                    Manage Plus
                  </button>
                </div>
              ) : (
                <>
                  {context && <p className="mt-3 text-body text-secondary">{context}</p>}

                  <h2 className="t-h2 mt-4">{currencyAmount(500)} a month, and more</h2>
                  <p className="mt-1 text-body text-secondary">You get them when you join, then every month.</p>

                  {/* Four perks. Not controls: no press, no tab stop. */}
                  <ul className="mt-4 grid list-none grid-cols-2 gap-x-4 gap-y-4">
                    <Perk icon={<PlusBadge size="lg" />} label="Gold badge" sub="In every room" />
                    <Perk icon={<HaloGlyph size={26} />} label="Halo" sub="A gift only members send" />
                    <Perk icon={<ComboGlyph size={26} />} label="Double Impact" sub="Gifts count twice" />
                    <Perk icon={<PinGlyph size={24} />} label="Pin a message" sub="Once a day" />
                  </ul>
                  <p className="mt-4 text-body text-secondary">Also a gold arrival when you walk in, and 14 days of replays from people you follow.</p>

                  {error && <p role="alert" className="mt-4 text-body text-live">{error}</p>}

                  {appleMissing ? (
                    <p className="mt-5 text-chat text-primary">Plus can&apos;t be bought in the app right now.</p>
                  ) : !data.salesEnabled ? (
                    <p className="mt-5 text-chat text-primary">Plus isn&apos;t on sale right now.</p>
                  ) : (
                    <button
                      ref={ctaRef}
                      type="button"
                      onClick={join}
                      disabled={working || applePending}
                      aria-busy={working || applePending || undefined}
                      className="q-btn q-btn-gold q-btn-lg mt-5 w-full"
                    >
                      {working ? 'Opening' : applePending ? 'Getting the price' : `Join Plus, ${priceLabel} a month`}
                    </button>
                  )}

                  {/* Honest terms. The Apple paragraph is the same one
                      SubscribeTierSheet uses, verbatim (Guideline 3.1.2). */}
                  <p className="mt-3 text-[13px] leading-[18px] text-secondary">
                    {useAppleIAP
                      ? 'Payment will be charged to your Apple ID account at confirmation of purchase. Subscription automatically renews monthly unless canceled at least 24 hours before the end of the current period. Your account will be charged for renewal within 24 hours prior to the end of the current period. You can manage and cancel your subscriptions by going to your Apple ID Settings → Subscriptions after purchase. No refunds for partial billing periods.'
                      : `${priceLabel || '$7.99'} renews monthly. Cancel anytime and keep Plus through the month you've paid for. Each month's ${CURRENCY.many} are about $2.38 of gifts to a creator, and they keep 80%.`}
                  </p>

                  <div className="mt-1 flex items-center gap-5 text-[13px] text-secondary">
                    <a href="/terms" className="inline-flex min-h-[44px] min-w-[44px] items-center underline underline-offset-2">Terms</a>
                    <a href="/privacy" className="inline-flex min-h-[44px] items-center underline underline-offset-2">Privacy</a>
                    <button type="button" onClick={restore} disabled={restoring} aria-busy={restoring || undefined} className="inline-flex min-h-[44px] items-center underline underline-offset-2">
                      {restoring ? 'Restoring' : 'Restore purchases'}
                    </button>
                  </div>
                  {restoreResult && <p role="status" className="text-body text-secondary">{restoreResult}</p>}
                </>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

function Perk({ icon, label, sub }: { icon: ReactNode; label: string; sub: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="flex h-7 w-7 flex-none items-center justify-center">{icon}</span>
      <span className="min-w-0">
        <b className="block text-body font-semibold text-primary">{label}</b>
        <span className="block text-body text-secondary">{sub}</span>
      </span>
    </li>
  );
}

export default PlusPaywallSheet;
