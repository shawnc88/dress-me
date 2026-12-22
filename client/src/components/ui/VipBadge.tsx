/** Membership level beside a name. The colour is a hint; the word carries it. */
const TIERS: Record<string, { label: string; color: string }> = {
  inner_circle: { label: 'Inner Circle', color: '#F5C044' },
  elite: { label: 'Elite', color: '#B3A3FF' },
  vip: { label: 'VIP', color: '#B3A3FF' },
  supporter: { label: 'Supporter', color: '#7FDCFF' },
};

export function VipBadge({ tier, size = 'sm' }: { tier: string; size?: 'sm' | 'md' }) {
  const t = TIERS[tier] || TIERS.supporter;
  return (
    <span
      className={`inline-flex flex-none items-center whitespace-nowrap font-semibold ${
        size === 'md' ? 'min-h-[26px] rounded-[8px] bg-ink-800 px-2.5 text-[14px]' : 'h-5 rounded-[6px] bg-ink-800 px-1.5 text-[13px] leading-none'
      }`}
      style={{ color: t.color }}
    >
      {t.label}
    </span>
  );
}

export function ChatVipBadge({ tier }: { tier: string }) {
  if (tier === 'supporter') return null;
  const t = TIERS[tier] || TIERS.supporter;
  return <span className="ml-1 text-[13px] font-semibold" style={{ color: t.color }}>{t.label}</span>;
}
