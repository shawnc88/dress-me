import { useState, useEffect } from 'react';
import PlusBadge from '@/components/plus/PlusBadge';
import { Face } from '@/components/ui/Face';
import { Row } from '@/components/ui/Row';
import { currencyAmount } from '@/lib/currency';
import { apiFetch } from '@/utils/api';

interface LeaderEntry {
  rank: number;
  user: { username: string; displayName: string; avatarUrl?: string | null };
  totalThreads: number;
  giftCount: number;
  /** Counts Double Impact. Absent on older responses. */
  score?: number;
  plus?: boolean;
}

/** Who has sent the most in this show. Nothing at all when nobody has. */
export function GiftLeaderboard({ streamId }: { streamId: string }) {
  const [leaders, setLeaders] = useState<LeaderEntry[]>([]);

  useEffect(() => {
    let alive = true;
    apiFetch(`/api/viral/leaderboard/${streamId}`)
      .then((data) => { if (alive) setLeaders(data.leaderboard || []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [streamId]);

  if (leaders.length === 0) return null;
  return (
    <section aria-label="This show" className="mb-5">
      <h3 className="text-body text-secondary">This show</h3>
      <div>
      {leaders.slice(0, 5).map((l) => (
        <Row
          key={l.rank}
          leading={<Face hueKey={l.user.username} name={l.user.displayName} src={l.user.avatarUrl} size={44} />}
          title={<>{l.plus && <PlusBadge size="sm" className="mr-1.5" />}{l.user.displayName}</>}
          value={currencyAmount(l.score ?? l.totalThreads)}
        />
      ))}
      </div>
    </section>
  );
}
