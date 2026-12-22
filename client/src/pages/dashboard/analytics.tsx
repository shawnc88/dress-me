import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useState } from 'react';
import { duration } from '@/components/creator/HostRoom';
import { GiftArt } from '@/components/gift/GiftArt';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { StatRow, type Stat } from '@/components/ui/LiveStreamMetrics';
import { Row } from '@/components/ui/Row';
import { getGift } from '@/lib/liveEffects/catalog';
import { creatorUsd } from '@/lib/money';
import { apiFetch } from '@/utils/api';

interface ShowLine {
  id: string; title: string; status: string; peakViewers: number; startedAt: string | null; endedAt: string | null;
  gifts: { threads: number; count: number }; _count: { chatMessages: number };
}
interface Analytics {
  summary: { avgDurationMin: number };
  giftsByType: { type: string; threads: number; count: number }[];
  topStreams: { peakViewers: number }[];
  recentStreams: ShowLine[];
}

const PERIODS = [7, 30, 90];
const short = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso));

export default function AnalyticsPage() {
  const router = useRouter();
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState(30);

  const load = useCallback(async (days: number) => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    setError('');
    try {
      setData(await apiFetch<Analytics>(`/api/creators/analytics?days=${days}`));
    } catch (err: any) {
      setData(null);
      setError(err?.statusCode === 403 ? 'creator' : 'failed');
    }
  }, [router]);
  useEffect(() => { load(period); }, [load, period]);

  const shows = (data?.recentStreams ?? []).filter((s) => s.startedAt);
  const most = Math.max(0, ...(data?.topStreams ?? []).map((s) => s.peakViewers), ...shows.map((s) => s.peakViewers));
  const stats: Stat[] = shows.length ? [
    { label: shows.length === 1 ? 'show' : 'shows', value: shows.length >= 20 ? '20+' : shows.length },
    ...(data!.summary.avgDurationMin > 0 ? [{ label: 'average length', value: duration(data!.summary.avgDurationMin * 60) }] : []),
    ...(most > 0 ? [{ label: 'most at once', value: most }] : []),
  ] : [];

  return (
    <Layout title="Analytics">
      <Head><title>Analytics - Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4 pt-3">
        <div role="group" aria-label="Period" className="flex gap-2">
          {PERIODS.map((d) => (
            <button key={d} type="button" aria-pressed={period === d} onClick={() => setPeriod(d)}
              className={`min-h-[44px] flex-1 rounded-full text-body font-medium active:opacity-60 ${period === d ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-900'}`}>
              {d} days
            </button>
          ))}
        </div>
        {error === 'creator' ? (
          <EmptyLine title="Set up your creator page first" action={{ label: 'Set up my page', href: '/become-creator', gold: true }} />
        ) : error ? (
          <EmptyLine title="Can't load your analytics" detail="Check your connection and try again." action={{ label: 'Try again', onClick: () => load(period) }} />
        ) : !data ? (
          <p role="status" className="py-7 text-body text-secondary">Loading</p>
        ) : !shows.length ? (
          <EmptyLine title={`No shows in the last ${period} days`} detail="After a show you see how long it ran, who was there and what it earned."
            action={{ label: 'Schedule a show', href: '/dashboard/go-live?schedule=1', gold: true }} />
        ) : (
          <>
            <StatRow stats={stats} className="py-7" />
            <h2 className="t-h2 pb-1">Shows</h2>
            {shows.map((s) => {
              const facts = [
                short(s.startedAt!),
                s.status === 'LIVE' ? 'live now' : s.endedAt ? duration((Date.parse(s.endedAt) - Date.parse(s.startedAt!)) / 1000) : '',
                s.peakViewers > 0 ? `${s.peakViewers} at once` : '',
                s._count.chatMessages > 0 ? `${s._count.chatMessages} ${s._count.chatMessages === 1 ? 'message' : 'messages'}` : '',
              ].filter(Boolean).join(', ');
              return <Row key={s.id} title={s.title || 'Untitled'} detail={facts} value={s.gifts.threads > 0 ? creatorUsd(s.gifts.threads) : undefined} />;
            })}
            {data.giftsByType.length > 0 && (
              <>
                <h2 className="t-h2 pb-1 pt-7">Gifts</h2>
                {data.giftsByType.map((g) => (
                  <Row key={g.type} leading={<GiftArt id={g.type} size={36} />} title={`${getGift(g.type).label}${g.count > 1 ? ` ×${g.count}` : ''}`} value={creatorUsd(g.threads)} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}
