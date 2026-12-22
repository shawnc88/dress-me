import { useEffect, useState } from 'react';
import { Crown, Lock, Users, Video } from 'lucide-react';
import { apiFetch } from '@/utils/api';

interface Props {
  onSubscribe: () => void;
  creatorName: string;
  /** Whose memberships to list. Without it no prices are shown. */
  creatorId?: string;
}

export interface CreatorTier {
  id: string;
  name: string;
  priceCents: number;
  benefits: string[];
  description?: string | null;
}

export const TIER_LOOK: Record<string, { label: string; color: string }> = {
  SUPPORTER: { label: 'Supporter', color: '#7FDCFF' },
  VIP: { label: 'VIP', color: '#B3A3FF' },
  INNER_CIRCLE: { label: 'Inner Circle', color: '#F5C044' },
};

/** The creator's own memberships and prices, as they set them. Null until loaded. */
export function useCreatorTiers(creatorId: string | undefined, enabled = true) {
  const [tiers, setTiers] = useState<CreatorTier[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!creatorId || !enabled) return;
    let live = true;
    setTiers(null);
    setFailed(false);
    apiFetch<{ tiers?: CreatorTier[] }>(`/api/creator-tiers/${creatorId}`)
      .then((d) => { if (live) setTiers(d.tiers || []); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [creatorId, enabled, attempt]);
  return { tiers, failed, retry: () => setAttempt((n) => n + 1) };
}

const INCLUDED = [
  { icon: Video, label: 'Join them live', desc: 'Be picked for the Suite, on camera' },
  { icon: Crown, label: 'A badge in chat', desc: 'Beside your name' },
  { icon: Lock, label: 'Members posts', desc: 'For members only' },
  { icon: Users, label: 'Picked sooner', desc: 'For the Suite' },
];

/** The membership card on a creator's profile. */
export function VipValueCard({ onSubscribe, creatorName, creatorId }: Props) {
  const { tiers } = useCreatorTiers(creatorId);
  return (
    <div className="space-y-3">
      <div className="mb-3">
        <p className="mb-1 text-[13px] leading-[16.5px] text-secondary">Memberships</p>
        <h3 className="font-display text-2xl font-[750] leading-[1.05] text-primary">Get closer to {creatorName}</h3>
      </div>

      <div className="mb-4 grid grid-cols-2 items-start gap-2.5">
        {INCLUDED.map((item) => (
          <div key={item.label} className="rounded-2xl border border-hairline p-3">
            <item.icon aria-hidden className="mb-1.5 h-4 w-4 text-secondary" strokeWidth={1.9} />
            <p className="text-[13px] font-semibold leading-[16.5px] text-primary">{item.label}</p>
            <p className="mt-0.5 text-[13px] leading-[16.5px] text-secondary">{item.desc}</p>
          </div>
        ))}
      </div>

      <div className="space-y-2.5">
        {(tiers ?? ['SUPPORTER', 'VIP', 'INNER_CIRCLE'].map((name): CreatorTier => ({ id: name, name, priceCents: 0, benefits: [] }))).map((t) => {
          const look = TIER_LOOK[t.name] || { label: t.name, color: 'var(--text-primary)' };
          return (
            <div key={t.id} className="min-h-[91.5px] rounded-2xl border border-hairline p-3.5">
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="text-base font-bold leading-none" style={{ color: look.color }}>{look.label}</span>
                {tiers && <span className="text-[13px] font-semibold leading-[16.5px] tabular-nums text-primary">${(t.priceCents / 100).toFixed(2)} a month</span>}
              </div>
              {tiers ? (
                <ul className="space-y-1">
                  {(t.benefits.length ? t.benefits.slice(0, 2) : t.description ? [t.description] : []).map((b) => <li key={b} className="text-[13px] leading-[16.5px] text-secondary">{b}</li>)}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Follow is the gold button on a profile. */}
      <button type="button" onClick={onSubscribe} className="q-btn q-btn-quiet w-full !min-h-[48px]">Become a member</button>
    </div>
  );
}
