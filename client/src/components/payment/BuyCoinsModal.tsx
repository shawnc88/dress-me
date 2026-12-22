import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Coins, Sparkles, Check, Loader2, Flame, Crown, Gift } from 'lucide-react';
import { isIAPAvailable, purchaseThreads, syncThreadPurchaseToBackend } from '@/services/iap';
import { useIAPStore } from '@/store/iapStore';
import { haptic } from '@/utils/native';
import { useMonetizationEvents } from '@/hooks/useMonetizationEvents';
import { usePlus, openPlusPaywall } from '@/lib/plus';
import PlusBadge from '@/components/plus/PlusBadge';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// 4 tiers — spec pricing with conversion-optimized layout.
// Amounts mirror server THREAD_PACKAGES until /api/threads/packages answers:
// threads + bonusThreads must be exactly what a purchase credits.
const PACKAGES = [
  {
    id: 'pack_500',
    appleProductId: 'bwm_threads_500',
    threads: 500,
    bonusThreads: 0,
    price: '$4.99',
    priceCents: 499,
    perThread: '$0.010',
    icon: Coins,
    color: 'text-primary',
    borderColor: 'border-white/10',
    bgColor: 'bg-white/[0.03]',
    socialProof: 'Good for a few gifts',
  },
  {
    id: 'pack_1050',
    appleProductId: 'bwm_threads_1200',
    threads: 1000,
    bonusThreads: 200,
    price: '$9.99',
    priceCents: 999,
    perThread: '$0.008',
    icon: Flame,
    color: 'text-brand-400',
    borderColor: 'border-brand-500/30',
    bgColor: 'bg-brand-500/5',
    tag: 'MOST POPULAR',
    tagColor: 'bg-brand-500',
    highlight: true,
    socialProof: 'Most supporters choose this',
  },
  {
    id: 'pack_5500',
    appleProductId: 'bwm_threads_3500',
    threads: 2500,
    bonusThreads: 625,
    price: '$24.99',
    priceCents: 2499,
    perThread: '$0.008',
    icon: Crown,
    color: 'text-amber-400',
    borderColor: 'border-amber-500/30',
    bgColor: 'bg-amber-500/5',
    tag: 'BEST VALUE',
    tagColor: 'bg-amber-500',
    savings: '25% extra',
    socialProof: 'Best coin value',
  },
  {
    id: 'pack_11500',
    appleProductId: 'bwm_threads_8000',
    threads: 5000,
    bonusThreads: 1250,
    price: '$49.99',
    priceCents: 4999,
    perThread: '$0.008',
    icon: Sparkles,
    color: 'text-violet-400',
    borderColor: 'border-violet-500/30',
    bgColor: 'bg-gradient-to-br from-violet-500/10 to-amber-500/5',
    tag: 'VIP PACK',
    tagColor: 'bg-gradient-to-r from-violet-500 to-amber-500',
    savings: '25% extra',
    socialProof: 'For top supporters',
  },
];

interface BuyCoinsModalProps {
  open: boolean;
  onClose: () => void;
  currentBalance: number;
  onPurchased?: (newBalance: number) => void;
}

export function BuyCoinsModal({ open, onClose, currentBalance, onPurchased }: BuyCoinsModalProps) {
  const [selected, setSelected] = useState<number>(1); // Default to "Most Popular"
  const [purchasing, setPurchasing] = useState(false);
  const [error, setError] = useState('');
  const [packages, setPackages] = useState(PACKAGES);

  const useAppleIAP = isIAPAvailable();
  const iapStore = useIAPStore();
  const { track } = useMonetizationEvents();
  // The monthly version of this exact decision. Members never see it, and
  // neither does an iOS build whose Plus product doesn't exist yet.
  const { plus, plusPurchasable } = usePlus();
  const showPlusRow = !plus && plusPurchasable;

  useEffect(() => {
    if (open && useAppleIAP && !iapStore.available) {
      iapStore.initialize();
    }
    if (open) {
      setSelected(1); // Reset to popular on open
      track('coin_package_view', { balance: currentBalance });
    }
  }, [open]);

  // The server decides what a pack credits, so show its number.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch(`${API_URL}/api/threads/packages`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!alive || !Array.isArray(d?.packages)) return;
        setPackages(PACKAGES.map(p => {
          const live = d.packages.find((s: any) => s.id === p.id);
          if (!live || !(live.coins > 0) || live.coins === p.threads + p.bonusThreads) return p;
          return { ...p, threads: live.coins, bonusThreads: 0, savings: undefined } as typeof p;
        }));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open]);

  async function handlePurchase() {
    if (purchasing) return;
    const pkg = packages[selected];
    haptic('medium');
    setPurchasing(true);
    setError('');

    if (useAppleIAP) {
      try {
        const me = JSON.parse(localStorage.getItem('user') || '{}');
        const result = await purchaseThreads(pkg.appleProductId, me.id || '');

        if (result.status === 'success' && result.transaction) {
          haptic('success');
          track('coin_purchase_success', { packageId: pkg.id, threads: pkg.threads + pkg.bonusThreads, provider: 'apple_iap' });
          try {
            const { balance } = await syncThreadPurchaseToBackend(result.transaction);
            onPurchased?.(balance);
            onClose();
            window.location.reload();
          } catch {
            setError('Purchase complete! Threads will appear shortly.');
            setTimeout(() => { onClose(); window.location.reload(); }, 2000);
          }
        } else if (result.status === 'cancelled') {
          // noop
        } else if (result.status === 'pending') {
          setError('Purchase is pending approval.');
        } else {
          setError('Purchase failed. Please try again.');
        }
      } catch (err: any) {
        setError(err.message || 'Purchase failed');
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
        setError(data?.error?.message || 'Payment failed');
      } else if (data.url) {
        window.location.href = data.url;
      } else if (data.devMode) {
        haptic('success');
        track('coin_purchase_success', { packageId: pkg.id, threads: pkg.threads + pkg.bonusThreads, provider: 'stripe_dev' });
        onPurchased?.(data.balance);
        onClose();
        window.location.reload();
      }
    } catch {
      setError('Payment failed. Please try again.');
    }
    setPurchasing(false);
  }

  if (!open) return null;

  const pkg = packages[selected];
  const totalThreads = pkg.threads + pkg.bonusThreads;
  const iapProduct = useAppleIAP
    ? iapStore.products.find(p => p.id === pkg.appleProductId)
    : undefined;
  const displayPrice = iapProduct?.displayPrice || pkg.price;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-end justify-center"
        onClick={onClose}
      >
        <motion.div
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          exit={{ y: '100%' }}
          transition={{ type: 'spring', damping: 28, stiffness: 300 }}
          className="w-full max-w-lg bg-surface-dark rounded-t-3xl overflow-hidden"
          onClick={e => e.stopPropagation()}
        >
          {/* Handle */}
          <div className="flex justify-center pt-3 pb-1">
            <div className="w-10 h-1 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="px-5 pt-2 pb-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-white text-lg font-extrabold">Get Threads</h3>
                <p className="text-tertiary text-xs">Send gifts to your favorite creators</p>
              </div>
              <button onClick={onClose} className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center">
                <X className="w-4 h-4 text-secondary" />
              </button>
            </div>

            {/* Balance pill */}
            <div className="flex items-center gap-2 mt-3 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.06]">
              <Coins className="w-4 h-4 text-amber-400" />
              <span className="text-tertiary text-xs">Balance:</span>
              <span className="text-white font-bold text-sm">{currentBalance.toLocaleString()}</span>
              <span className="text-decorative text-xs">threads</span>
            </div>
          </div>

          {/* What coins are for */}
          <div className="mx-5 mb-3 flex items-center gap-3 text-[11px] text-decorative">
            <span className="flex items-center gap-1"><Gift className="w-3 h-3 text-amber-400" /> Send gifts</span>
            <span className="text-white/10">·</span>
            <span className="flex items-center gap-1"><Crown className="w-3 h-3 text-violet-400" /> Get noticed</span>
            <span className="text-white/10">·</span>
            <span className="flex items-center gap-1"><Sparkles className="w-3 h-3 text-brand-400" /> Top supporter</span>
          </div>

          {/* ─── Plus, above the packs ───
              The honest side-by-side: the $4.99 pack below is still the
              fastest fix and still first; this is the monthly version of it.
              No "best value" sticker, no comparison table, no pre-selection —
              tapping it closes this sheet and opens the paywall, so there are
              never two purchase surfaces stacked on each other. */}
          {showPlusRow && (
            <div className="px-5 pb-3">
              <div className="relative flex items-center gap-3 p-4 rounded-2xl plus-metal-card">
                <div className="relative w-11 h-11 rounded-xl plus-tile flex items-center justify-center flex-shrink-0">
                  <PlusBadge size="lg" glow={false} />
                </div>
                <div className="relative flex-1 min-w-0">
                  <p className="text-white font-extrabold text-base leading-tight">Plus · 500 Threads every month</p>
                  <p className="text-tertiary text-[11px] mt-1 leading-relaxed">
                    $7.99/mo · plus Halo, the gold badge, Double Impact
                  </p>
                </div>
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    haptic('light');
                    onClose();
                    openPlusPaywall('balance');
                  }}
                  className="relative min-h-[44px] px-4 rounded-full flex-shrink-0 plus-tile text-[12px] font-extrabold"
                >
                  Join Plus
                </motion.button>
              </div>
            </div>
          )}

          {/* Package list — vertical cards, larger tap targets */}
          <div className="px-5 space-y-2.5 pb-3">
            {packages.map((p, i) => {
              const isSelected = selected === i;
              const Icon = p.icon;
              const iapProd = useAppleIAP
                ? iapStore.products.find(pr => pr.id === p.appleProductId)
                : undefined;
              const price = iapProd?.displayPrice || p.price;
              const total = p.threads + p.bonusThreads;

              return (
                <motion.button
                  key={p.id}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => { setSelected(i); haptic('light'); track('coin_package_click', { packageId: p.id, threads: total }); }}
                  className={`relative w-full flex items-center gap-3 p-4 rounded-2xl border transition-all text-left ${
                    isSelected
                      ? `${p.borderColor} ${p.bgColor} ring-1 ring-brand-500/20`
                      : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.04]'
                  } ${(p as any).highlight ? 'scale-[1.02]' : ''}`}
                >
                  {/* Tag */}
                  {(p as any).tag && (
                    <div className={`absolute -top-2.5 left-4 px-2.5 py-0.5 rounded-full ${(p as any).tagColor} text-[11px] font-extrabold text-white tracking-wider`}>
                      {(p as any).tag}
                    </div>
                  )}

                  {/* Icon */}
                  <div className={`w-11 h-11 rounded-xl ${isSelected ? p.bgColor : 'bg-white/[0.04]'} border ${isSelected ? p.borderColor : 'border-white/[0.06]'} flex items-center justify-center flex-shrink-0`}>
                    <Icon className={`w-5 h-5 ${p.color}`} />
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-white font-extrabold text-base">{total.toLocaleString()}</span>
                      <span className="text-decorative text-[11px]">threads</span>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      {p.bonusThreads > 0 && (
                        <span className="text-emerald-400 text-[11px] font-bold">+{p.bonusThreads.toLocaleString()} bonus</span>
                      )}
                      {(p as any).savings && (
                        <span className="text-emerald-400/60 text-[11px]">{(p as any).savings}</span>
                      )}
                    </div>
                  </div>

                  {/* Price */}
                  <div className="text-right flex-shrink-0">
                    <p className="text-white font-bold text-sm">{price}</p>
                    <p className="text-white/20 text-[11px]">{(p as any).socialProof || `${p.perThread}/ea`}</p>
                  </div>

                  {/* Selection indicator */}
                  <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                    isSelected ? 'border-brand-500 bg-brand-500' : 'border-white/20'
                  }`}>
                    {isSelected && <Check className="w-3 h-3 text-white" />}
                  </div>
                </motion.button>
              );
            })}
          </div>

          {/* Error */}
          {error && (
            <div className="px-5 pb-2">
              <p className="text-red-400 text-xs text-center">{error}</p>
            </div>
          )}

          {/* Purchase button */}
          <div className="px-5 pb-6 pt-1 safe-area-pb">
            <motion.button
              whileTap={{ scale: 0.97 }}
              onClick={handlePurchase}
              disabled={purchasing}
              className="w-full py-4 rounded-2xl gradient-premium text-white font-bold disabled:opacity-40 transition-opacity flex items-center justify-center gap-2 shadow-lg shadow-brand-500/20"
            >
              {purchasing ? (
                <><Loader2 className="w-5 h-5 animate-spin" /> Processing...</>
              ) : (
                <>
                  <Gift className="w-5 h-5" />
                  Get {totalThreads.toLocaleString()} Threads — {displayPrice}
                </>
              )}
            </motion.button>
            <p className="text-center text-decorative text-[11px] mt-3 leading-relaxed px-2">
              {useAppleIAP
                ? 'Payment will be charged to your Apple ID account at confirmation of purchase. Threads are a one-time purchase and are non-refundable and non-transferable.'
                : 'Secure one-time payment. Threads are non-refundable and non-transferable.'}
            </p>
            <div className="flex items-center justify-center gap-3 mt-2 text-[11px]">
              <a href="/terms" className="text-decorative underline">Terms of Use (EULA)</a>
              <a href="/privacy" className="text-decorative underline">Privacy Policy</a>
            </div>
            {useAppleIAP && (
              <button
                onClick={async () => {
                  try {
                    const { restorePurchases } = await import('@/services/iap');
                    await restorePurchases();
                  } catch {}
                }}
                className="block mx-auto mt-2 text-decorative text-[11px] underline"
              >
                Restore Purchases
              </button>
            )}
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
