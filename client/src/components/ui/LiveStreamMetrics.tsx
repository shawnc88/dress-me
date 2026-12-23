import { ReactNode, useEffect, useRef, useState } from 'react';
import { Row } from '@/components/ui/Row';
import { apiFetch } from '@/utils/api';

export interface Stat { label: string; value: ReactNode }

/** Two to four figures side by side: the one stat row every creator screen uses. */
export function StatRow({ stats, className = '' }: { stats: Stat[]; className?: string }) {
  if (!stats.length) return null;
  return (
    <dl className={`flex flex-wrap gap-x-7 gap-y-4 ${className}`}>
      {stats.map((s) => (
        <div key={s.label} className="flex min-w-[72px] flex-col-reverse">
          <dt className="mt-0.5 text-body text-secondary">{s.label}</dt>
          <dd className="t-h1 tabular-nums">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface Metrics {
  currentViewers: number;
  peakViewers: number;
  likes: number;
  comments: number;
  gifts: number;
  shares: number;
  followConversions: number;
}

/** The true counts for a live show. `here` is the number the room itself shows, when the caller knows it. Who is here is always told; the rest only once it is more than zero. */
export function LiveStreamMetrics({ streamId, here, onGifts }: { streamId: string; here?: number; /** A gift came in since the last look. */ onGifts?: () => void }) {
  const gifts = useRef<number | null>(null);
  const told = useRef(onGifts);
  told.current = onGifts;
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const read = () => {
      apiFetch<{ metrics: Metrics }>(`/api/engagement/${streamId}/metrics`)
        .then((d) => {
          setMetrics(d.metrics); setFailed(false);
          if (gifts.current !== null && d.metrics.gifts !== gifts.current) told.current?.();
          gifts.current = d.metrics.gifts;
        })
        .catch(() => setFailed(true)); // keep the last true answer
    };
    read();
    const t = setInterval(read, 10_000);
    return () => clearInterval(t);
  }, [streamId]);

  if (!metrics) return failed ? <p className="py-4 text-body text-secondary">Can&apos;t load the counts right now.</p> : null;
  const rows: [string, number][] = [
    ['Most at once', metrics.peakViewers], ['Messages', metrics.comments], ['Gifts', metrics.gifts],
    ['Likes', metrics.likes], ['New followers', metrics.followConversions], ['Shares', metrics.shares],
  ];
  return (
    <div>
      <Row title="Here now" value={(here ?? metrics.currentViewers).toLocaleString()} />
      {rows.filter(([, n]) => n > 0).map(([label, n]) => <Row key={label} title={label} value={n.toLocaleString()} />)}
    </div>
  );
}
