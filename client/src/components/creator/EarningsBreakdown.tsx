import { useEffect, useState } from 'react';
import { GiftArt } from '@/components/gift/GiftArt';
import { Face } from '@/components/ui/Face';
import { getGift } from '@/lib/liveEffects/catalog';
import { creatorUsd } from '@/lib/money';
import { apiFetch } from '@/utils/api';

interface Breakdown {
  totalThreads: number;
  totalGifts: number;
  topSupporters: { userId: string; username: string; displayName: string; avatarUrl: string | null; totalThreads: number; giftCount: number }[];
  giftTypeBreakdown: { type: string; count: number; threads: number }[];
}

/** One show's gifts: who sent them, and which. In a sheet on Earnings. */
export function EarningsBreakdown({ streamId, creatorId }: { streamId: string; creatorId: string }) {
  const [data, setData] = useState<Breakdown | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setData(null); setFailed(false);
    apiFetch(`/api/creators/growth/${creatorId}/earnings-breakdown?streamId=${streamId}`)
      .then((r) => { if (live) setData(r.breakdown); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [streamId, creatorId]);

  if (failed) return <p role="alert" className="py-4 text-body text-secondary">Can&apos;t load this show right now. Close it and try again.</p>;
  if (!data) return <p role="status" className="py-4 text-body text-secondary">Loading</p>;
  const line = 'flex min-h-[60px] items-center gap-3 border-t border-hairline py-2';
  return (
    <div>
      <p className="t-h1 tabular-nums">{creatorUsd(data.totalThreads)}</p>
      <p className="mt-1 text-body text-secondary">{data.totalGifts === 0 ? 'No gifts in this show.' : data.totalGifts === 1 ? 'From 1 gift' : `From ${data.totalGifts} gifts`}</p>
      {data.topSupporters.length > 0 && (
        <>
          <h3 className="t-h2 pb-2 pt-6">Who sent them</h3>
          <ul>
            {data.topSupporters.map((p) => (
              <li key={p.userId} className={line}>
                <Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} />
                <span className="t-name min-w-0 flex-1 truncate">{p.displayName}</span>
                <span className="text-body tabular-nums text-secondary">{creatorUsd(p.totalThreads)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {data.giftTypeBreakdown.length > 0 && (
        <>
          <h3 className="t-h2 pb-2 pt-6">Gifts</h3>
          <ul>
            {data.giftTypeBreakdown.map((g) => (
              <li key={g.type} className={line}>
                <GiftArt id={g.type} size={36} />
                <span className="t-name min-w-0 flex-1 truncate">{getGift(g.type).label}{g.count > 1 ? ` ×${g.count}` : ''}</span>
                <span className="text-body tabular-nums text-secondary">{creatorUsd(g.threads)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
