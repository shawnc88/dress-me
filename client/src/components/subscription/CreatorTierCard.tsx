import { Check } from 'lucide-react';
import { VipBadge } from '@/components/ui/VipBadge';

interface CreatorTierCardProps {
  tier: {
    id: string;
    name: string;
    priceCents: number;
    yearlyPriceCents?: number | null;
    description: string;
    benefits: string[];
    slotLimit?: number | null;
    subscriberCount?: number;
    /** The App Store's own price text, when we have it. */
    displayPrice?: string;
  };
  isCurrentTier?: boolean;
  onSubscribe: (tierId: string) => void;
  onUpgrade?: (tierId: string) => void;
  disabled?: boolean;
  /** What the shown price covers. */
  per?: 'month' | 'year';
  /** The one gold button on the sheet. */
  gold?: boolean;
}

const LABEL: Record<string, string> = { SUPPORTER: 'Supporter', VIP: 'VIP', INNER_CIRCLE: 'Inner Circle' };

export function CreatorTierCard({ tier, isCurrentTier, onSubscribe, onUpgrade, disabled, per = 'month', gold = false }: CreatorTierCardProps) {
  const label = LABEL[tier.name] || tier.name;
  const full = tier.slotLimit ? (tier.subscriberCount || 0) >= tier.slotLimit : false;

  return (
    <section aria-label={label} className="rounded-[20px] bg-ink-950 p-4">
      <div className="flex items-start justify-between gap-3">
        <VipBadge tier={tier.name.toLowerCase()} size="md" />
        <p className="flex-none text-right text-primary">
          <span className="t-h2 tabular-nums">{tier.displayPrice || `$${(tier.priceCents / 100).toFixed(2)}`}</span>{' '}
          <span className="text-body text-secondary">a {per}</span>
        </p>
      </div>
      {tier.description && <p className="mt-2 text-body text-secondary">{tier.description}</p>}
      {per === 'month' && !!tier.yearlyPriceCents && (
        <p className="mt-1 text-body text-secondary">or ${(tier.yearlyPriceCents / 100).toFixed(2)} a year</p>
      )}

      <ul className="mb-4 mt-3 space-y-2">
        {tier.benefits.map((b) => (
          <li key={b} className="flex items-start gap-2.5 text-body text-primary">
            <Check aria-hidden className="mt-0.5 h-4 w-4 flex-none text-tertiary" strokeWidth={2.2} />
            {b}
          </li>
        ))}
      </ul>

      {tier.slotLimit ? <p className="mb-3 text-body text-secondary">{tier.subscriberCount || 0} of {tier.slotLimit} places taken</p> : null}

      {isCurrentTier ? (
        <p className="flex min-h-[44px] items-center justify-center gap-2 text-body font-semibold text-secondary"><Check aria-hidden className="h-4 w-4" /> Your membership</p>
      ) : full ? (
        <p className="flex min-h-[44px] items-center justify-center text-body font-semibold text-secondary">Full</p>
      ) : (
        <button
          type="button"
          onClick={() => (onUpgrade ? onUpgrade(tier.id) : onSubscribe(tier.id))}
          disabled={disabled}
          className={`q-btn w-full !min-h-[48px] ${gold ? 'q-btn-gold' : 'q-btn-quiet'}`}
        >
          {onUpgrade ? `Change to ${label}` : `Join ${label}`}
        </button>
      )}
    </section>
  );
}
