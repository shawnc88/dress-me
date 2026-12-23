import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useState } from 'react';
import type { GetServerSideProps } from 'next';
import { ChevronLeft } from 'lucide-react';
import { Note, muxStill } from '@/components/home/ClipApron';
import { PosterGrid, RemindPoster } from '@/components/home/LiveTab';
import { SubscribeTierSheet } from '@/components/subscription/SubscribeTierSheet';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { Row } from '@/components/ui/Row';
import { goBack } from '@/lib/back';
import { downloadIcs, showState, showUrl, toShow, wasLiveLabel } from '@/lib/shows';
import { ApiError, apiFetch } from '@/utils/api';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SITE_URL = 'https://bewithme.live';

interface OgClass {
  title: string;
  teacher: string;
  scheduledFor: string | null;
  avatarUrl: string | null;
  isClass: boolean;
}

function ClassHead({ og, id }: { og: OgClass | null; id: string }) {
  if (!og) return <Head><title>Be With Me</title></Head>;
  const url = `${SITE_URL}/class/${id}`;
  const title = `${og.title}, ${og.isClass ? 'a live class with' : 'live with'} ${og.teacher} | Be With Me`;
  const when = og.scheduledFor
    // Drawn on the server, which has no idea where the reader is: name the zone.
    ? new Date(og.scheduledFor).toLocaleString('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short' })
    : null;
  const desc = when
    ? `Join ${og.teacher} live on Be With Me, ${when}.`
    : `Join ${og.teacher} live on Be With Me.`;
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={desc} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={desc} />
      <meta property="og:url" content={url} />
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="BeWithMe Live" />
      {og.avatarUrl && <meta property="og:image" content={og.avatarUrl} />}
      <meta name="twitter:card" content="summary" />
    </Head>
  );
}

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const id = String(ctx.params?.id || '');
  let og: OgClass | null = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${API_URL}/api/streams/${encodeURIComponent(id)}`, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const s = data?.stream;
      if (s) {
        const avatar = s.creator?.user?.avatarUrl;
        og = {
          title: s.title || 'Live stream',
          teacher: s.creator?.user?.displayName || s.creator?.user?.username || 'a creator',
          scheduledFor: s.scheduledFor || null,
          avatarUrl: typeof avatar === 'string' && avatar.startsWith('http') ? avatar : null,
          isClass: s.category === 'education',
        };
      }
    }
  } catch {}
  return { props: { og } };
};

/** The show page, and the link people share. One poster for every kind of show; it turns into Join when it starts. */
export default function ShowPage({ og }: { og: OgClass | null }) {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [stream, setStream] = useState<any>(null);
  const [hasAccess, setHasAccess] = useState(false);
  const [host, setHost] = useState<any>(null);
  const [clips, setClips] = useState<any[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'gone' | 'failed'>('loading');
  const [recorded, setRecorded] = useState(false);
  const [showSubscribe, setShowSubscribe] = useState(false);
  const [report, setReport] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2400);
    return () => clearTimeout(t);
  }, [note]);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await apiFetch<{ stream: any; playbackUrl: string | null }>(`/api/streams/${id}`);
      setStream(data.stream);
      // The server holds back playback on gated shows for people who are not members.
      setHasAccess(data.stream.streamType === 'PUBLIC' || !!data.playbackUrl);
      setStatus('ready');
      const username = data.stream?.creator?.user?.username;
      if (username) {
        apiFetch(`/api/users/profile/${encodeURIComponent(username)}`)
          .then((p) => { setHost(p.user); setClips((p.reels || []).slice(0, 9)); })
          .catch(() => {});
      }
    } catch (e) {
      setStatus(e instanceof ApiError && e.statusCode < 500 ? 'gone' : 'failed');
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // While it is booked, watch for the moment it starts: Join appears in place,
  // nobody has to refresh.
  const booked = stream?.status === 'SCHEDULED';
  useEffect(() => {
    if (!id || !booked) return;
    const poll = setInterval(() => {
      if (document.hidden) return;
      apiFetch<{ streamStatus?: string }>(`/api/streams/${id}/status`)
        .then((d) => { if (d?.streamStatus && d.streamStatus !== 'SCHEDULED') load(); })
        .catch(() => {});
    }, 10_000);
    return () => clearInterval(poll);
  }, [id, booked, load]);

  // Over: only promise a recording that is really there.
  const over = !!stream && stream.status !== 'SCHEDULED' && stream.status !== 'LIVE';
  useEffect(() => {
    if (!over) return;
    apiFetch(`/api/streams/${id}/replay`).then(() => setRecorded(true)).catch((e) => setRecorded(e instanceof ApiError && e.statusCode === 403));
  }, [over, id]);

  const back = (
    <button type="button" onClick={() => goBack('/')} aria-label="Back" className="top-action !text-[#fff]">
      <ChevronLeft aria-hidden className="h-[26px] w-[26px]" strokeWidth={1.9} />
    </button>
  );

  if (status !== 'ready' || !stream) {
    return (
      <>
        <ClassHead og={og} id={id} />
        <main className="under-notch mx-auto min-h-[100dvh] max-w-[430px] bg-ground px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
          <div className="-ml-2.5">{back}</div>
          {status === 'gone' && <EmptyLine title="This show isn't here" detail="It may have been taken down." action={{ label: "See what's on", href: '/?tab=live' }} />}
          {status === 'failed' && <EmptyLine title="The show didn't load." action={{ label: 'Try again', onClick: () => { setStatus('loading'); load(); } }} />}
        </main>
      </>
    );
  }

  const show = toShow(stream);
  const isClass = stream.category === 'education';
  const name = show.creator.displayName;
  const username = show.creator.username;
  const gated = stream.streamType !== 'PUBLIC';
  const canAdd = booked && show.scheduledFor && showState(show) !== 'missed';
  const followers = typeof host?.followerCount === 'number' && host.followerCount > 0
    ? `${host.followerCount.toLocaleString()} ${host.followerCount === 1 ? 'follower' : 'followers'}` : `@${username}`;

  return (
    <>
      <ClassHead og={{ title: stream.title, teacher: name, scheduledFor: stream.scheduledFor || null, avatarUrl: og?.avatarUrl || null, isClass }} id={id} />
      <main className="under-notch mx-auto min-h-[100dvh] max-w-[430px] bg-ground" style={{ paddingBottom: 'calc(var(--tabbar-h) + 28px)' }}>
        <div className="relative">
          <div className="absolute left-1.5 z-10" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>{back}</div>
          {over ? (
            <section className="relative overflow-hidden rounded-b-[28px] bg-ink-900 px-4 pb-[18px]" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 71px)' }}>
              <h1 className="t-h1 break-words">{show.title || `${name}'s show`}</h1>
              <p className="mt-2 text-body text-secondary">{name}. {stream.endedAt ? wasLiveLabel(stream.endedAt) : 'This show has ended'}.</p>
              {recorded && <button type="button" onClick={() => router.push(`/replay/${show.id}`)} className="q-btn q-btn-lg q-btn-gold mt-[22px] w-full">Watch the recording</button>}
            </section>
          ) : (
            <RemindPoster show={show} topGap={71} onNote={setNote} onOpen={() => (hasAccess ? router.push(`/stream/${show.id}`) : setShowSubscribe(true))} />
          )}
        </div>

        <div className="px-4">
          {stream.description && <p className="whitespace-pre-line break-words pt-4 text-chat text-primary">{stream.description}</p>}
          {gated && <p className="pt-3 text-body text-secondary">For {name}&apos;s members.{!hasAccess && !over ? ' Become a member to come in.' : ''}</p>}
          <div className="pt-2">
            {username && (
              <Row leading={<Face hueKey={username} name={name} src={host?.avatarUrl || show.creator.avatarUrl} />} title={name} detail={host ? followers : ' '} href={`/profile/${username}`} />
            )}
            {canAdd && <Row title="Add to calendar" onClick={() => downloadIcs(show.title, name, show.scheduledFor!, showUrl(show.id))} />}
          </div>
          {clips.length > 0 && (
            <>
              <h2 className="t-h2 pb-2.5 pt-5">Clips from {name}</h2>
              <PosterGrid names={false} tiles={clips.map((r: any) => ({ id: r.id, href: `/reels/${r.id}`, name: r.caption || `A clip from ${name}`, still: r.thumbnailUrl || muxStill(r.muxPlaybackId, 360) }))} />
            </>
          )}
          <button type="button" onClick={() => setReport(true)} className="mt-4 flex min-h-[44px] items-center text-body text-secondary active:opacity-60">Report or block</button>
        </div>
      </main>

      <ReportSheet open={report} onClose={() => setReport(false)} targetCreatorId={stream.creatorId} targetStreamId={show.id} targetName={username} onBlocked={() => router.replace('/')} />
      {stream.creatorId && (
        <SubscribeTierSheet creatorId={stream.creatorId} creatorName={name} isOpen={showSubscribe} onClose={() => { setShowSubscribe(false); load(); }} />
      )}
      <Note>{note}</Note>
    </>
  );
}
