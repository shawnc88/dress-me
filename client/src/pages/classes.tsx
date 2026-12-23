import Head from 'next/head';
import { useEffect, useState } from 'react';
import { Layout } from '@/components/layout/Layout';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { LiveTag } from '@/components/ui/LiveTag';
import { Row } from '@/components/ui/Row';
import { formatShow } from '@/lib/shows';
import { apiFetch } from '@/utils/api';

interface ClassStream {
  id: string;
  title: string;
  status: string;
  scheduledFor: string | null;
  viewerCount: number;
  thumbnailUrl: string | null;
  muxPlaybackId: string | null;
  creator: { username?: string; displayName?: string; avatarUrl?: string };
}

function ClassRow({ s }: { s: ClassStream }) {
  const name = s.creator.displayName || s.creator.username || 'A teacher';
  const live = s.status === 'LIVE';
  const when = !live && s.scheduledFor ? formatShow(s.scheduledFor) : null;
  return (
    <Row
      leading={<Face hueKey={s.creator.username} name={name} src={s.creator.avatarUrl} live={live} />}
      title={s.title}
      detail={when ? `${name}, ${when.distance === 'today' ? 'today' : when.day} at ${when.time}` : name}
      value={live ? <LiveTag /> : undefined}
      href={`/class/${s.id}`}
    />
  );
}

export default function Classes() {
  const [live, setLive] = useState<ClassStream[]>([]);
  const [upcoming, setUpcoming] = useState<ClassStream[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch('/api/search/explore?category=education')
      .then(data => {
        const streams: ClassStream[] = data?.streams || [];
        setLive(streams.filter(s => s.status === 'LIVE'));
        // Scheduled classes need a real future-ish time — go-live drafts
        // (SCHEDULED with no scheduledFor) and long-stale rows are noise here.
        const cutoff = Date.now() - 2 * 60 * 60 * 1000;
        setUpcoming(
          streams
            .filter(s => s.status === 'SCHEDULED' && s.scheduledFor && new Date(s.scheduledFor).getTime() > cutoff)
            .sort((a, b) => new Date(a.scheduledFor!).getTime() - new Date(b.scheduledFor!).getTime()),
        );
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [tries]);

  return (
    <Layout>
      <Head><title>Classes · Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4">
        <h1 className="t-h1 pb-2 pt-1 text-primary">Classes</h1>
        {!loading && (failed ? (
          <EmptyLine title="The classes didn't load." action={{ label: 'Try again', onClick: () => setTries((n) => n + 1) }} />
        ) : (
          <>
            {live.length > 0 && <section aria-label="On now" className="pb-3">{live.map((s) => <ClassRow key={s.id} s={s} />)}</section>}
            {upcoming.length > 0 && (
              <section className="pb-3">
                <h2 className="t-h2 pb-1 pt-3">Next</h2>
                {upcoming.map((s) => <ClassRow key={s.id} s={s} />)}
              </section>
            )}
            {live.length === 0 && upcoming.length === 0 && <EmptyLine title="No classes booked" detail="When someone books one, it shows up here." />}
            <div className="border-t border-hairline">
              <Row title="Teach a class" detail="Pick a day and share the link" href="/dashboard/go-live?mode=class" />
            </div>
          </>
        ))}
      </div>
    </Layout>
  );
}
