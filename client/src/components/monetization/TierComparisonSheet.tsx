import { useEffect } from 'react';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { useMonetizationEvents } from '@/hooks/useMonetizationEvents';
import { TIER_LOOK, useCreatorTiers } from './VipValueCard';

interface Props {
  open: boolean;
  onClose: () => void;
  onSelectTier: (tier: string) => void;
  creatorId: string;
}

/** Every membership this creator sells, with their own prices and what each includes. */
export function TierComparisonSheet({ open, onClose, onSelectTier, creatorId }: Props) {
  const { track } = useMonetizationEvents();
  const { tiers, failed, retry } = useCreatorTiers(creatorId, open);

  useEffect(() => {
    if (open) track('tier_comparison_view', { creatorId });
  }, [open, creatorId, track]);

  return (
    <GlassBottomSheet open={open} onClose={onClose} title="Compare memberships" maxHeight="88dvh">
      {failed ? (
        <EmptyLine title="Can't load memberships." detail="Check your connection and try again." action={{ label: 'Try again', onClick: retry }} />
      ) : !tiers ? (
        <div role="status" aria-label="Loading memberships" className="space-y-6 py-2">
          {[0, 1, 2].map((i) => <div key={i} className="h-28 rounded-2xl bg-ink-800" />)}
        </div>
      ) : tiers.length === 0 ? (
        <EmptyLine title="No memberships yet." />
      ) : (
        <ul>
          {tiers.map((t) => {
            const look = TIER_LOOK[t.name] || { label: t.name, color: 'var(--text-primary)' };
            return (
              <li key={t.id} className="border-t border-hairline py-4 first:border-t-0 first:pt-1">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="t-name" style={{ color: look.color }}>{look.label}</p>
                    <p className="text-body tabular-nums text-primary">${(t.priceCents / 100).toFixed(2)} a month</p>
                  </div>
                  <button type="button" onClick={() => onSelectTier(t.name)} aria-label={`Choose ${look.label}`} className="q-btn q-btn-quiet flex-none">Choose</button>
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-4 marker:text-tertiary">
                  {t.benefits.map((b) => <li key={b} className="text-body text-secondary">{b}</li>)}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </GlassBottomSheet>
  );
}
