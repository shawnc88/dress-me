import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { isIAPAvailable, purchaseThreads, syncThreadPurchaseToBackend } from '@/services/iap';
import { useAuthStore } from '@/store/authStore';
import { useIAPStore } from '@/store/iapStore';
import { haptic } from '@/utils/native';
import { useMonetizationEvents } from '@/hooks/useMonetizationEvents';
import { usePlus, openPlusPaywall } from '@/lib/plus';
import PlusBadge from '@/components/plus/PlusBadge';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { GiftArt } from '@/components/gift/GiftArt';
import { GIFTS } from '@/lib/liveEffects/catalog';
import { Row } from '@/components/ui/Row';
import { pageRoot } from '@/components/gift/primitives';
import { CURRENCY, currencyAmount } from '@/lib/currency';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Same ids, products and prices as the server. `coins` is what the server
// credits; the live figure from /api/threads/packages replaces it once loaded.
const PACKAGES = [
  { id: 'pack_500', appleProductId: 'bwm_threads_500', coins: 500, price: '$4.99' },
  { id: 'pack_1050', appleProductId: 'bwm_threads_1200', coins: 1200, price: '$9.99' },
  { id: 'pack_5500', appleProductId: 'bwm_threads_3500', coins: 3125, price: '$24.99' },
  { id: 'pack_11500', appleProductId: 'bwm_threads_8000', coins: 6250, price: '$49.99' },
];

/** The smallest pack that covers a shortfall. */
export function packFor(short: number): string {
  return (PACKAGES.find((p) => p.coins >= short) ?? PACKAGES[PACKAGES.length - 1]).id;
}

interface BuyCoinsModalProps {
  open: boolean;
  onClose: () => void;
  currentBalance: number;
  /** The caller carries on from here, for example with the gift the coins were for. Without it the page reloads. */
  onPurchased?: (newBalance: number) => void;
  /** The page is about to go away: for this Stripe checkout, or (nothing passed) to reload after an Apple payment. */
  beforeLeave?: (checkout?: string) => void;
  /** Open with this pack chosen. */
  packId?: string;
}

/** The dearest gift anyone can send that this many buys, and how many of it. */
function enoughFor(coins: number) {
  const gift = GIFTS.filter((g) => !g.plusOnly && g.cost <= coins).sort((a, b) => b.cost - a.cost)[0] ?? GIFTS[0];
  return { gift, times: Math.max(1, Math.floor(coins / gift.cost)) };
}

export function BuyCoinsModal({ open, onClose, currentBalance, onPurchased, beforeLeave, packId }: BuyCoinsModalProps) {
  const [selected, setSelected] = useState<number>(1);
  const [purchasing, setPurchasing] = useState(false);
  const [error, setError] = useState('');

  const useAppleIAP = isIAPAvailable();
  const iapStore = useIAPStore();
  const { track } = useMonetizationEvents();
  // The monthly version of this exact decision. Members never see it, and
  // neither does an iOS build whose Plus product doesn't exist yet.
  const { plus, plusPurchasable, data: plusData } = usePlus();
  const showPlusRow = !plus && plusPurchasable;

  useEffect(() => {
    if (open && useAppleIAP && !iapStore.available) {
      iapStore.initialize();
    }
    if (open) {
      setSelected(Math.max(0, packId ? PACKAGES.findIndex((p) => p.id === packId) : 1));
      track('coin_package_view', { balance: currentBalance });
    }
  }, [open]);

  // What each pack really credits, from the server that credits it.
  const [credited, setCredited] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch(`${API_URL}/api/threads/packages`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && Array.isArray(d?.packages)) setCredited(Object.fromEntries(d.packages.map((p: any) => [p.id, p.coins])));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open]);
  const coinsOf = (p: (typeof PACKAGES)[number]) => credited[p.id] ?? p.coins;

  /** A reload here would kill whatever the caller starts with the new coins, such as sending a gift. */
  function bought(balance: number) {
    if (!onPurchased) { onClose(); window.location.reload(); return; }
    onPurchased(balance);
    onClose();
    useAuthStore.getState().fetchMe().catch(() => {});
  }

  async function handlePurchase() {
    if (purchasing) return;
    const pkg = PACKAGES[selected];
    haptic('medium');
    setPurchasing(true);
    setError('');

    if (useAppleIAP) {
      try {
        const me = JSON.parse(localStorage.getItem('user') || '{}');
        const result = await purchaseThreads(pkg.appleProductId, me.id || '');

        if (result.status === 'success' && result.transaction) {
          haptic('success');
          track('coin_purchase_success', { packageId: pkg.id, threads: coinsOf(pkg), provider: 'apple_iap' });
          try {
            const { balance } = await syncThreadPurchaseToBackend(result.transaction);
            bought(balance);
          } catch {
            setError(`Paid. Your ${CURRENCY.many} will show up shortly.`);
            // Not onClose: that would call off a gift still waiting for these coins.
            beforeLeave?.();
            setTimeout(() => window.location.reload(), 2000);
          }
        } else if (result.status === 'cancelled') {
          // noop
        } else if (result.status === 'pending') {
          setError('Waiting for approval.');
        } else {
          setError("The purchase didn't go through. Try again.");
        }
      } catch (err: any) {
        setError(err.message || "The purchase didn't go through.");
      }
      setPurchasing(false);
      return;
    }

    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_URL}/api/threads/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ packageId: pkg.id }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data?.error?.message || "The payment didn't go through.");
      } else if (data.url) {
        if (data.sessionId) beforeLeave?.(data.sessionId);
        window.location.href = data.url;
      } else if (data.devMode) {
        haptic('success');
        track('coin_purchase_success', { packageId: pkg.id, threads: coinsOf(pkg), provider: 'stripe_dev' });
        bought(data.balance);
      }
    } catch {
      setError("The payment didn't go through. Try again.");
    }
    setPurchasing(false);
  }

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const priceOf = (p: (typeof PACKAGES)[number]) =>
    (useAppleIAP ? iapStore.products.find((x) => x.id === p.appleProductId)?.displayPrice : undefined) || p.price;
  const pkg = PACKAGES[selected];

  // Its own layer on the page: it opens from inside sheets and the room's strip.
  return createPortal(
    <div className="relative z-[9999]">
      <GlassBottomSheet open={open} onClose={onClose} title={`Add ${CURRENCY.many}`} maxHeight="92vh" locked={purchasing}>
        <p className="text-body tabular-nums text-secondary">You have {currencyAmount(currentBalance)}</p>

        <div role="radiogroup" aria-label={`How many ${CURRENCY.many}`} className="-mx-1 mt-2">
          {PACKAGES.map((p, i) => {
            const on = selected === i;
            const enough = enoughFor(coinsOf(p));
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => { setSelected(i); haptic('light'); track('coin_package_click', { packageId: p.id, threads: coinsOf(p) }); }}
                data-hue="blue"
                className={`flex min-h-[68px] w-full items-center gap-3 rounded-2xl px-3 text-left active:opacity-60 ${on ? 'on-field' : ''}`}
              >
                <span aria-hidden className={`flex h-6 w-6 flex-none items-center justify-center rounded-full ${on ? 'bg-gold-400 text-[color:var(--on-gold)]' : 'border-2 border-[rgb(var(--fg)/.4)]'}`}>
                  {on && <Check className="h-4 w-4" strokeWidth={3} />}
                </span>
                <GiftArt id={enough.gift.id} size={44} />
                <span className="min-w-0 flex-1">
                  <span className="t-name block tabular-nums text-primary">{currencyAmount(coinsOf(p))}</span>
                  <span className="block text-body text-secondary">Enough for {enough.times} {enough.times > 1 && !/s$/.test(enough.gift.label) ? `${enough.gift.label}s` : enough.gift.label}</span>
                </span>
                <span className="t-name flex-none tabular-nums text-primary">{priceOf(p)}</span>
              </button>
            );
          })}
        </div>

        {/* The monthly version of the same decision. It closes this sheet
            first, so two ways to pay are never stacked. */}
        {showPlusRow && (
          <div className="border-t border-hairline">
            <Row
              leading={<PlusBadge size="lg" glow={false} />}
              title={`Plus, ${currencyAmount(500)} every month`}
              detail={`$${(plusData.priceCents / 100).toFixed(2)} a month`}
              onClick={() => { haptic('light'); onClose(); openPlusPaywall('balance'); }}
            />
          </div>
        )}

        {error && <p role="alert" className="pt-2 text-body text-live">{error}</p>}

        <button
          type="button"
          onClick={handlePurchase}
          disabled={purchasing}
          aria-busy={purchasing || undefined}
          className="q-btn q-btn-lg q-btn-gold mt-3 w-full"
        >
          {purchasing ? 'Processing' : `Buy ${currencyAmount(coinsOf(pkg))}, ${priceOf(pkg)}`}
        </button>
        <p className="mt-3 text-label text-tertiary">
          {useAppleIAP
            ? 'Payment will be charged to your Apple ID account at confirmation of purchase. Threads are a one-time purchase and are non-refundable and non-transferable.'
            : 'Secure one-time payment. Threads are non-refundable and non-transferable.'}
        </p>
        <div className="mt-1 flex flex-wrap gap-x-5 text-label text-secondary">
          <a href="/terms" className="inline-flex min-h-[44px] items-center underline">Terms of Use (EULA)</a>
          <a href="/privacy" className="inline-flex min-h-[44px] items-center underline">Privacy Policy</a>
          {useAppleIAP && (
            <button
              type="button"
              onClick={async () => {
                try {
                  const { restorePurchases } = await import('@/services/iap');
                  await restorePurchases();
                } catch {}
              }}
              className="inline-flex min-h-[44px] items-center underline"
            >
              Restore Purchases
            </button>
          )}
        </div>
      </GlassBottomSheet>
    </div>,
    pageRoot(),
  );
}
