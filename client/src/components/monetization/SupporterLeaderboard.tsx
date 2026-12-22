import { useState, useEffect } from 'react';
import { Face } from '@/components/ui/Face';
import { Row } from '@/components/ui/Row';
import { VipBadge } from '@/components/ui/VipBadge';
import { currencyAmount } from '@/lib/currency';
import { useMonetizationEvents } from '@/hooks/useMonetizationEvents';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface LeaderEntry {
  rank: number;
  user: { username: string; displayName: string; avatarUrl?: string | null };
  totalThreads: number;
  giftCount: number;
  tier: string | null;
}

interface Props {
  creatorId: string;
  /** Five rows instead of ten. */
  compact?: boolean;
}

/** The creator's supporters of all time. */
export function SupporterLeaderboard({ creatorId, compact }: Props) {
  const [leaders, setLeaders] = useState<LeaderEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { track } = useMonetizationEvents();

  useEffect(() => {
    let alive = true;
    fetch(`${API_URL}/api/monetization/leaderboard/${creatorId}`)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((data) => {
        if (!alive) return;
        setLeaders(data.leaderboard || []);
        if (data.leaderboard?.length > 0) track('leaderboard_view', { creatorId });
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [creatorId, track]);

  if (failed) return <p className="py-3 text-body text-secondary">Supporters can&apos;t be shown right now.</p>;
  if (!leaders) return <div className="min-h-[64px]" />;
  if (leaders.length === 0) return <p className="py-3 text-body text-secondary">Nobody has sent a gift yet.</p>;

  return (
    <section aria-label="All time">
      <h3 className="text-body text-secondary">All time</h3>
      <div>
      {leaders.slice(0, compact ? 5 : 10).map((l) => (
        <Row
          key={l.user.username}
          leading={<Face name={l.user.displayName} src={l.user.avatarUrl} size={44} />}
          title={<>{l.user.displayName}{l.tier && <span className="ml-2 align-middle"><VipBadge tier={l.tier.toLowerCase()} size="sm" /></span>}</>}
          value={currencyAmount(l.totalThreads)}
        />
      ))}
      </div>
    </section>
  );
}
