/**
 * /replays: the last 14 days from creators you follow.
 *
 * The server may answer 403 PLUS_REQUIRED with a `preview` array; then the real
 * last few shows are listed behind one plain line about Plus.
 *
 * Contract: GET /api/replays?following=1 -> rows, or 403 { preview: [...] }.
 * A 404 means recordings aren't on this server yet: the page is simply empty.
 */
import { useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { trackPlusPromptShown } from '@/lib/analytics';
import { replayRowsFrom, replayThumb, type ReplayRow } from '@/lib/replays';
import { wasLiveLabel } from '@/lib/shows';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function ReplaysPage() {
  const { plus, plusPurchasable } = usePlus();
  const [rows, setRows] = useState<ReplayRow[]>([]);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<'signin' | 'failed' | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setProblem(null);
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    fetch(`${API_URL}/api/replays?following=1`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 401) { setProblem('signin'); return; }
        if (res.status === 404 || res.status === 501) return;
        const body = await res.json().catch(() => null);
        if (res.status === 403) {
          setLocked(true);
          setRows(replayRowsFrom(body).slice(0, 6));
          return;
        }
        if (!res.ok) { setProblem('failed'); return; }
        setRows(replayRowsFrom(body));
      })
      .catch(() => { if (alive) setProblem('failed'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [tries]);

  // The locked shelf is a Plus prompt — report it once, like every other.
  useEffect(() => {
    if (locked) trackPlusPromptShown('replay', { surface: 'replays_shelf' });
  }, [locked]);

  const shut = locked && !plus;
  return (
    <Layout>
      <Head><title>Recordings · Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4">
        <h1 className="t-h1 pt-1 text-primary">Recordings</h1>
        <p className="mt-1.5 text-body text-secondary">Shows from people you follow, for 14 days.</p>

        {shut && (
          <div className="mt-5 rounded-2xl bg-ink-900 p-4">
            <p className="t-name text-primary">Recordings are part of Plus</p>
            <p className="text-body text-secondary">Watch everything they did in the last two weeks.</p>
            {plusPurchasable && (
              <button type="button" onClick={() => openPlusPaywall('replay')} className="q-btn q-btn-lg q-btn-gold mt-4 w-full">Join Plus, $7.99 a month</button>
            )}
          </div>
        )}

        {loading ? (
          <div className="mt-5 grid grid-cols-2 gap-2.5" aria-hidden>
            {[0, 1, 2, 3].map((i) => <div key={i} className="aspect-[106/160] rounded-2xl bg-ink-900" />)}
          </div>
        ) : rows.length > 0 ? (
          <div className="mt-5 grid grid-cols-2 gap-x-2.5 gap-y-5">
            {rows.map((row) => <RecordingTile key={row.id} row={row} locked={shut} />)}
          </div>
        ) : problem === 'signin' ? (
          <EmptyLine title="Sign in to see them" detail="Recordings from people you follow come here." action={{ label: 'Sign in', href: '/auth/login', gold: true }} />
        ) : problem === 'failed' ? (
          <EmptyLine title="The recordings didn't load." action={{ label: 'Try again', onClick: () => setTries((n) => n + 1) }} />
        ) : !locked ? (
          <EmptyLine title="Nothing here yet" detail="When someone you follow has been live, you can watch it here." action={{ label: 'Find people', href: '/search' }} />
        ) : null}
      </div>
    </Layout>
  );
}

function RecordingTile({ row, locked }: { row: ReplayRow; locked: boolean }) {
  const thumb = replayThumb(row);
  const label = row.endedAt ? wasLiveLabel(row.endedAt) : 'Recording';
  const body = (
    <>
      <span className="relative block aspect-[106/160] overflow-hidden rounded-2xl bg-ink-900">
        {thumb && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumb} alt="" loading="lazy" decoding="async" draggable={false} onError={(e) => { e.currentTarget.style.display = 'none'; }} className={`h-full w-full object-cover ${locked ? 'opacity-40' : ''}`} />
        )}
      </span>
      <span className="t-name mt-2 line-clamp-2 break-words text-primary">{row.title}</span>
      <span className="block truncate text-body text-secondary">{row.creatorName || 'A creator'}</span>
      <span className="block truncate text-label font-normal text-tertiary">{label}{!locked && row.watched ? ', watched' : ''}</span>
    </>
  );
  if (locked) {
    return <button type="button" onClick={() => openPlusPaywall('replay')} aria-label={`${row.title}, for Plus members`} className="min-w-0 text-left active:opacity-60">{body}</button>;
  }
  return <Link href={`/replay/${row.id}`} className="block min-w-0 active:opacity-60">{body}</Link>;
}
