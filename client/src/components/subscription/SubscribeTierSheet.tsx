import { useState, useEffect } from 'react';
import { CreatorTierCard } from './CreatorTierCard';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { apiFetch } from '@/utils/api';
import {
  isIAPAvailable,
  getActiveSubscriptions,
  pickFreeSlotProduct,
  productForTierInGroup,
  slotGroupIndexOf,
} from '@/services/iap';
import { useIAPStore } from '@/store/iapStore';
import { track } from '@/lib/analytics';

interface AppleMembership {
  creatorId: string;
  creatorName: string;
  tierName: string;
  providerSubscriptionId?: string | null;
}

interface SubscribeTierSheetProps {
  creatorId: string;
  creatorName: string;
  isOpen: boolean;
  onClose: () => void;
  currentTierId?: string | null;
  currentSubStatus?: string | null;
  currentSubProvider?: string | null;
  currentSubCancelAtPeriodEnd?: boolean;
  currentSubPeriodEnd?: string | null;
}

export function SubscribeTierSheet({
  creatorId, creatorName, isOpen, onClose, currentTierId,
  currentSubStatus, currentSubProvider, currentSubCancelAtPeriodEnd, currentSubPeriodEnd,
}: SubscribeTierSheetProps) {
  const [tiers, setTiers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscribing, setSubscribing] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [billingInterval, setBillingInterval] = useState<'month' | 'year'>('month');
  // Apple allows ONE active subscription per subscription group per Apple ID.
  // The membership slot groups (bwm_s2..s5) let a fan hold up to 5 concurrent
  // creator memberships; track ALL of them plus the device's active StoreKit
  // transactions so a tier tap buys into a free slot when one exists and only
  // offers a switch when every slot is taken (or the slot products haven't
  // been approved by App Review yet — they don't load until then).
  const [myMemberships, setMyMemberships] = useState<AppleMembership[]>([]);
  const [activeTxs, setActiveTxs] = useState<{ productId: string; originalTransactionId: string }[]>([]);
  const [switchTarget, setSwitchTarget] = useState<any | null>(null);
  const [switchFrom, setSwitchFrom] = useState<AppleMembership | null>(null);
  const [switching, setSwitching] = useState(false);

  const useAppleIAP = isIAPAvailable();
  const iapStore = useIAPStore();

  useEffect(() => {
    if (!isOpen || !creatorId) return;
    track('paywall_viewed', { creatorId });
    setLoading(true);
    setError(null);

    // Load tiers from backend
    const loadTiers = apiFetch(`/api/creator-tiers/${creatorId}`)
      .then(data => setTiers(data.tiers || []))
      .catch((err) => setError(err.message || 'Failed to load tiers'));

    // Initialize IAP products if on iOS. Also re-initialize when a previous
    // attempt yielded ZERO products (transient StoreKit/network failure) —
    // otherwise every subsequent purchase tap dead-ends on "Product not
    // available" with no recovery until app relaunch.
    const loadIAP = useAppleIAP && (!iapStore.available || iapStore.products.length === 0)
      ? iapStore.initialize()
      : Promise.resolve();

    // iOS: find ALL the user's active Apple memberships across the platform
    const loadMemberships = useAppleIAP && localStorage.getItem('token')
      ? apiFetch('/api/fan-subscriptions/me')
          .then((d) => {
            const subs = (d.subscriptions || []).filter(
              (s: any) => s.provider === 'APPLE_IAP' && s.status === 'ACTIVE',
            );
            setMyMemberships(subs.map((sub: any) => ({
              creatorId: sub.creatorId,
              creatorName: sub.creator?.user?.displayName || sub.creator?.user?.username || 'another creator',
              tierName: sub.tier?.name || 'SUPPORTER',
              providerSubscriptionId: sub.providerSubscriptionId,
            })));
          })
          .catch(() => {})
      : Promise.resolve();

    // iOS: the device's active StoreKit transactions tell us which slot
    // groups are occupied on this Apple ID (and which group each membership
    // lives in, for plan changes).
    const loadActiveTxs = useAppleIAP
      ? getActiveSubscriptions()
          .then((txs) => setActiveTxs(txs.map(t => ({
            productId: t.productId,
            originalTransactionId: t.originalTransactionId,
          }))))
          .catch(() => {})
      : Promise.resolve();

    Promise.all([loadTiers, loadIAP, loadMemberships, loadActiveTxs]).finally(() => setLoading(false));
  }, [isOpen, creatorId]);

  async function handleSubscribe(tierId: string) {
    const token = localStorage.getItem('token');
    if (!token) { window.location.href = '/auth/login'; return; }

    // Find the tier to get its name for IAP product lookup
    const tier = tiers.find(t => t.id === tierId);

    // iOS: use Apple IAP — and NEVER fall through to Stripe from a native build
    // (Guideline 3.1.1). If the tier lookup fails, surface an error, don't Stripe.
    if (useAppleIAP) {
      if (!tier) {
        setError('This tier is unavailable right now. Please try again.');
        return;
      }
      setSubscribing(true);
      setError(null);

      // One live retry if products aren't loaded yet — the sheet may have
      // opened before StoreKit responded, or the initial load failed.
      if (useIAPStore.getState().products.length === 0) {
        await useIAPStore.getState().initialize();
      }
      const products = useIAPStore.getState().products;
      const activeProductIds = activeTxs.map(t => t.productId);
      const mine = myMemberships.find(m => m.creatorId === creatorId);

      let product: ReturnType<typeof iapStore.getProductForTier>;
      if (mine) {
        // Existing membership to THIS creator → plan change. Must purchase in
        // the SAME slot group as the current sub so Apple prorates instead of
        // opening a second subscription.
        const tx = activeTxs.find(t => t.originalTransactionId === mine.providerSubscriptionId);
        const groupIndex = tx ? slotGroupIndexOf(tx.productId) : 0;
        product = productForTierInGroup(products, tier.name, billingInterval, groupIndex)
          || useIAPStore.getState().getProductForTier(tier.name, billingInterval);
      } else {
        // New creator membership → buy into a free slot group.
        product = pickFreeSlotProduct(products, tier.name, billingInterval, activeProductIds);
        if (!product && myMemberships.length > 0) {
          // Every slot taken (or the slot products aren't approved/loaded
          // yet) → offer to move an existing membership instead.
          setSubscribing(false);
          setSwitchFrom(myMemberships.length === 1 ? myMemberships[0] : null);
          setSwitchTarget(tier);
          return;
        }
      }
      if (!product) {
        setSubscribing(false);
        setError(`Couldn't reach the App Store for ${tier.name} pricing. Check your connection and try again.`);
        return;
      }

      try {
        const me = JSON.parse(localStorage.getItem('user') || '{}');
        const result = await iapStore.purchase(product.id, me.id || '', creatorId, tierId);

        if (result === 'success') {
          onClose();
          window.location.reload();
        } else if (result === 'cancelled') {
          // User cancelled — do nothing
        } else if (result === 'pending') {
          setError('Purchase is pending approval. You\'ll get access once approved.');
        } else {
          // Surface the underlying failure so it's diagnosable (App Review
          // reports "an error message" — a bare generic tells us nothing).
          const detail = useIAPStore.getState().error;
          setError(detail ? `Purchase failed: ${detail}` : 'Purchase failed. Please try again.');
        }
      } catch (err: any) {
        setError(err.message || 'Purchase failed');
      } finally {
        setSubscribing(false);
      }
      return;
    }

    // Web: use Stripe
    setSubscribing(true);
    setError(null);
    try {
      const data = await apiFetch('/api/fan-subscriptions/checkout', {
        method: 'POST',
        body: JSON.stringify({ tierId }),
      });
      if (data.url) {
        window.location.href = data.url;
      } else if (data.subscription) {
        onClose();
        window.location.reload();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to subscribe');
    } finally {
      setSubscribing(false);
    }
  }

  async function handleUpgrade(tierId: string) {
    // On iOS an upgrade is just a StoreKit purchase of the new product — Apple
    // handles subscription-group proration. NEVER call the Stripe upgrade
    // endpoint from a native build (Guideline 3.1.1; also 500s for Apple subs).
    if (useAppleIAP) {
      return handleSubscribe(tierId);
    }
    setSubscribing(true);
    setError(null);
    try {
      await apiFetch('/api/fan-subscriptions/upgrade', {
        method: 'POST',
        body: JSON.stringify({ creatorId, newTierId: tierId }),
      });
      onClose();
      window.location.reload();
    } catch (err: any) {
      setError(err.message || 'Failed to upgrade');
    } finally {
      setSubscribing(false);
    }
  }

  async function handleConfirmSwitch() {
    if (!switchTarget || !switchFrom) return;
    const sameTier = switchTarget.name === switchFrom.tierName;
    setSwitching(true);
    setError(null);
    try {
      if (sameTier) {
        // Same tier, new creator: no StoreKit purchase needed — the Apple
        // subscription is unchanged, the server just re-points which creator
        // it supports.
        await apiFetch('/api/fan-subscriptions/switch-creator', {
          method: 'POST',
          body: JSON.stringify({ creatorId, fromCreatorId: switchFrom.creatorId }),
        });
      } else {
        // Different tier: StoreKit plan-change purchase (Apple prorates), then
        // re-point the membership (idempotent with the webhook/restore paths).
        // The purchase must happen INSIDE the from-membership's slot group —
        // any other group would open a second subscription instead.
        const tx = activeTxs.find(t => t.originalTransactionId === switchFrom.providerSubscriptionId);
        const groupIndex = tx ? slotGroupIndexOf(tx.productId) : 0;
        let product = productForTierInGroup(iapStore.products, switchTarget.name, billingInterval, groupIndex);
        if (!product) {
          await useIAPStore.getState().initialize();
          product = productForTierInGroup(useIAPStore.getState().products, switchTarget.name, billingInterval, groupIndex)
            || useIAPStore.getState().getProductForTier(switchTarget.name, billingInterval);
        }
        if (!product) throw new Error("Couldn't reach the App Store. Check your connection and try again.");
        const me = JSON.parse(localStorage.getItem('user') || '{}');
        const result = await iapStore.purchase(product.id, me.id || '', creatorId, switchTarget.id);
        if (result === 'cancelled') {
          setSwitching(false);
          setSwitchTarget(null);
          setSwitchFrom(null);
          return;
        }
        if (result !== 'success') {
          const detail = useIAPStore.getState().error;
          throw new Error(detail ? `Purchase failed: ${detail}` : 'Purchase failed. Please try again.');
        }
        try {
          await apiFetch('/api/fan-subscriptions/switch-creator', {
            method: 'POST',
            body: JSON.stringify({ creatorId, tierName: switchTarget.name, fromCreatorId: switchFrom.creatorId }),
          });
        } catch {
          // webhook/restore also re-point — non-fatal
        }
      }
      setSwitchTarget(null);
      setSwitchFrom(null);
      onClose();
      window.location.reload();
    } catch (err: any) {
      setError(err.message || 'Switch failed. Please try again.');
      setSwitchTarget(null);
      setSwitchFrom(null);
    } finally {
      setSwitching(false);
    }
  }

  async function handleCancel() {
    if (!confirm('Cancel your subscription? You\'ll keep access until the end of your current billing period.')) return;
    setCanceling(true);
    setError(null);
    try {
      await apiFetch('/api/fan-subscriptions/cancel', {
        method: 'POST',
        body: JSON.stringify({ creatorId }),
      });
      onClose();
      window.location.reload();
    } catch (err: any) {
      setError(err.message || 'Failed to cancel');
    } finally {
      setCanceling(false);
    }
  }

  async function handleRestore() {
    setRestoring(true);
    setRestoreResult(null);
    setError(null);
    try {
      if (useAppleIAP) {
        // iOS: restore via StoreKit 2 then sync to backend
        const count = await iapStore.restore(creatorId);
        if (count > 0) {
          setRestoreResult(`Restored ${count} subscription(s)`);
          setTimeout(() => { onClose(); window.location.reload(); }, 1500);
        } else {
          setRestoreResult('No purchases found to restore');
        }
      } else {
        // Web fallback
        const data = await apiFetch('/api/fan-subscriptions/restore', {
          method: 'POST',
          body: JSON.stringify({ signedTransactions: [] }),
        });
        if (data.count > 0) {
          setRestoreResult(`Restored ${data.count} subscription(s)`);
          setTimeout(() => { onClose(); window.location.reload(); }, 1500);
        } else {
          setRestoreResult('No purchases found to restore');
        }
      }
    } catch (err: any) {
      setError(err.message || 'Restore failed');
    } finally {
      setRestoring(false);
    }
  }

  const isSubscribed = currentSubStatus === 'ACTIVE';
  const isCanceling = currentSubCancelAtPeriodEnd;

  const tierName = (name: string) => ({ SUPPORTER: 'Supporter', VIP: 'VIP', INNER_CIRCLE: 'Inner Circle' } as Record<string, string>)[name] || name;
  const backFromSwitch = () => { if (switching) return; setSwitchTarget(null); setSwitchFrom(null); };

  // Moving a membership from another creator (iOS, every slot taken): same
  // sheet, one question.
  if (switchTarget) {
    return (
      <GlassBottomSheet open={isOpen} onClose={backFromSwitch} title="Switch your membership?" maxHeight="88dvh" locked={switching}>
        {myMemberships.length > 1 && (
          <div role="radiogroup" aria-label="Which membership to move" className="mb-3">
            <p className="mb-1 text-body text-secondary">Which one should move?</p>
            {myMemberships.map((m) => {
              const on = switchFrom?.creatorId === m.creatorId;
              return (
                <button
                  key={m.creatorId}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setSwitchFrom(m)}
                  disabled={switching}
                  className="flex min-h-[56px] w-full items-center gap-3 border-t border-hairline text-left first-of-type:border-t-0"
                >
                  <span aria-hidden className={`h-5 w-5 flex-none rounded-full border-2 ${on ? 'border-gold-400 bg-gold-400' : 'border-[var(--text-tertiary)]'}`} />
                  <span className="t-name min-w-0 flex-1 truncate">{m.creatorName}</span>
                  <span className="text-body text-secondary">{tierName(m.tierName)}</span>
                </button>
              );
            })}
          </div>
        )}
        <p className="text-chat text-secondary">
          {!switchFrom
            ? `Pick which membership to move to ${creatorName}.`
            : switchTarget.name === switchFrom.tierName
              ? `Your membership is with ${switchFrom.creatorName} now. Move it to ${creatorName}? Your billing stays the same and you won't be charged again.`
              : `Your membership is with ${switchFrom.creatorName} now. Move it to ${creatorName} and change your plan? Apple will adjust your billing.`}
        </p>
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={backFromSwitch} disabled={switching} className="q-btn q-btn-quiet flex-1 !min-h-[48px]">Keep it</button>
          <button type="button" onClick={handleConfirmSwitch} disabled={switching || !switchFrom} aria-busy={switching || undefined} className="q-btn q-btn-gold flex-1 !min-h-[48px]">
            {switching ? 'Switching' : 'Switch'}
          </button>
        </div>
      </GlassBottomSheet>
    );
  }

  const nearlyFull = useAppleIAP && myMemberships.length > 0
    && !myMemberships.some(m => m.creatorId === creatorId)
    && !pickFreeSlotProduct(iapStore.products, 'SUPPORTER', 'month', activeTxs.map(t => t.productId));

  return (
    <GlassBottomSheet open={isOpen} onClose={onClose} title={isSubscribed ? 'Your membership' : `Join ${creatorName}`} maxHeight="90dvh" locked={subscribing || canceling || restoring || iapStore.purchasing}>
      {!isSubscribed && <p className="mb-4 text-body text-secondary">Pick a membership. Cancel any time.</p>}

      {/* Every membership slot is in use (iOS): choosing here offers a switch */}
      {nearlyFull && (
        <p className="mb-4 text-body text-secondary">
          {myMemberships.length === 1
            ? `Your membership is with ${myMemberships[0].creatorName}. Choosing one here moves it to ${creatorName}.`
            : `All ${myMemberships.length} of your memberships are in use. Choosing one here lets you move one to ${creatorName}.`}
        </p>
      )}

      {error && (
        <div role="alert" className="mb-4 flex items-start gap-3">
          <p className="min-w-0 flex-1 text-body text-live">{error}</p>
          <button type="button" onClick={() => setError(null)} className="-my-3 min-h-[44px] px-1 text-body font-semibold text-secondary">Dismiss</button>
        </div>
      )}

      {isSubscribed && (
        <div className="mb-4">
          <p className="t-name">{creatorName}</p>
          <p className="text-body text-secondary">
            {isCanceling ? 'Canceled.' : 'Active.'}
            {currentSubPeriodEnd && ` ${isCanceling ? 'Yours until' : 'Renews'} ${new Date(currentSubPeriodEnd).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}.`}
            {currentSubProvider === 'APPLE_IAP' && ' Billed by Apple.'}
          </p>
        </div>
      )}

      {loading ? (
        <div role="status" aria-label="Loading memberships" className="space-y-3">
          {[0, 1].map((i) => <div key={i} className="h-52 rounded-[20px] bg-ink-950" />)}
        </div>
      ) : tiers.length === 0 ? (
        !error && <EmptyLine title="No memberships yet." detail={`${creatorName} hasn't set any up.`} />
      ) : (
        <>
          {tiers.some(t => t.yearlyPriceCents) && (
            <div role="group" aria-label="Billing" className="mb-4 flex gap-1 rounded-full bg-ink-950 p-1">
              {(['month', 'year'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setBillingInterval(v)}
                  aria-pressed={billingInterval === v}
                  className={`min-h-[44px] flex-1 rounded-full text-body font-semibold ${billingInterval === v ? 'bg-ink-800 text-primary' : 'text-secondary'}`}
                >
                  {v === 'month' ? 'Monthly' : 'Yearly'}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-3">
            {tiers.map((tier, i) => {
              // On iOS, show Apple IAP pricing if available
              const iapProduct = useAppleIAP
                ? iapStore.getProductForTier(tier.name, billingInterval)
                : undefined;
              const yearly = billingInterval === 'year' && !!tier.yearlyPriceCents;

              return (
                <CreatorTierCard
                  key={tier.id}
                  tier={{
                    ...tier,
                    // Override price with Apple IAP price when available
                    ...(iapProduct ? {
                      priceCents: Math.round(iapProduct.price * 100),
                      displayPrice: iapProduct.displayPrice,
                    } : {}),
                    // Show yearly price if in yearly mode
                    ...(yearly ? { priceCents: tier.yearlyPriceCents } : {}),
                  }}
                  per={yearly ? 'year' : 'month'}
                  gold={!isSubscribed && i === 0}
                  isCurrentTier={tier.id === currentTierId}
                  onSubscribe={handleSubscribe}
                  onUpgrade={currentTierId ? handleUpgrade : undefined}
                  disabled={subscribing || iapStore.purchasing}
                />
              );
            })}
          </div>

          {/* ─── Subscription Terms (Apple Guideline 3.1.2) ─── */}
          <p className="mt-5 text-[13px] leading-[18px] text-secondary">
            {useAppleIAP
              ? `Payment will be charged to your Apple ID account at confirmation of purchase. Subscription automatically renews ${billingInterval === 'year' ? 'yearly' : 'monthly'} unless canceled at least 24 hours before the end of the current period. Your account will be charged for renewal within 24 hours prior to the end of the current period. You can manage and cancel your subscriptions by going to your Apple ID Settings → Subscriptions after purchase. No refunds for partial billing periods.`
              : `Subscriptions auto-renew ${billingInterval === 'year' ? 'yearly' : 'monthly'} at the price shown unless canceled at least 24 hours before the end of the current period. Your account will be charged for renewal within 24 hours prior to the end of the current period. Manage or cancel in your account settings. No refunds for partial billing periods.`}
          </p>
          <div className="flex gap-5 text-[13px]">
            <a href="/terms" className="flex min-h-[44px] items-center text-secondary underline">Terms of Use (EULA)</a>
            <a href="/privacy" className="flex min-h-[44px] items-center text-secondary underline">Privacy Policy</a>
          </div>
        </>
      )}

      {isSubscribed && !isCanceling && (
        <button type="button" onClick={handleCancel} disabled={canceling} aria-busy={canceling || undefined} className="q-btn q-btn-quiet mt-3 w-full">
          {canceling ? 'Canceling' : 'Cancel membership'}
        </button>
      )}
      {isSubscribed && currentSubProvider === 'APPLE_IAP' && (
        <p className="mt-2 text-center text-[13px] leading-[18px] text-secondary">To cancel an Apple subscription, go to Settings, your name, then Subscriptions.</p>
      )}

      <button type="button" onClick={handleRestore} disabled={restoring} aria-busy={restoring || undefined} className="mt-2 flex min-h-[44px] w-full items-center justify-center text-body font-semibold text-secondary">
        {restoring ? 'Restoring' : 'Restore purchases'}
      </button>
      {restoreResult && <p role="status" className="text-center text-body text-secondary">{restoreResult}</p>}
    </GlassBottomSheet>
  );
}
