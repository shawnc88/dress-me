import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { AfterShow } from '@/components/creator/AfterShow';
import { AnnounceCard } from '@/components/creator/AnnounceCard';
import { ScheduleEditor } from '@/components/creator/ScheduleEditor';
import { BookedShow } from '@/components/creator/YesPlaces';
import AwayGiftsCard, { awayTotal, useAwayGifts } from '@/components/gift/AwayGiftsCard';
import DoubleImpactSetting, { primeHourLabel, primeHourOf, type PrimeHour } from '@/components/gift/DoubleImpactSetting';
import ThankYouCard, { useGiftWeek } from '@/components/gift/ThankYouCard';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { LiveTag } from '@/components/ui/LiveTag';
import { LiveStreamMetrics } from '@/components/ui/LiveStreamMetrics';
import { Row } from '@/components/ui/Row';
import { goBack } from '@/lib/back';
import { creatorUsd } from '@/lib/money';
import { showState, toShow, wasLiveLabel, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';

interface Me { id: string; username: string; displayName: string; role: string }
interface RecentStream { id: string; title: string; status: string; startedAt: string | null; endedAt: string | null }
interface PastLive { id: string; title: string; endedAt: string; free: boolean; thumbUrl: string | null }
type Sheet = 'recordings' | 'away' | 'thanks' | 'announce' | 'impact' | 'end' | null;

const HOUR = 3_600_000;

export default function Dashboard() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);
  const [recent, setRecent] = useState<RecentStream[] | null>(null);
  const [booked, setBooked] = useState<Show | null>(null);
  // Each figure is a value, 'failed', or undefined while it loads. Never a stand-in zero.
  const [available, setAvailable] = useState<string | 'failed'>();
  const [past, setPast] = useState<PastLive[] | 'failed'>();
  const [prime, setPrime] = useState<PrimeHour | 'failed'>();
  const [creatorId, setCreatorId] = useState('');
  const [sheet, setSheet] = useState<Sheet>(null);
  const [planning, setPlanning] = useState(false); // "Set the next one", from the recap
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState('');

  const creator = !!me;
  const away = useAwayGifts(creator);
  const week = useGiftWeek(me?.username);

  const load = useCallback(async () => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    setFailed(false);
    try {
      const { user } = await apiFetch<{ user: Me }>('/api/auth/me');
      if (user.role !== 'CREATOR' && user.role !== 'ADMIN') { router.replace('/become-creator'); return; }

      apiFetch('/api/threads/payouts')
        .then((d) => setAvailable(creatorUsd(d.withdrawable ?? Math.max(0, d.balance - (d.heldThreads || 0)))))
        .catch(() => setAvailable('failed'));
      apiFetch<{ pastLives: PastLive[] }>(`/api/users/profile/${encodeURIComponent(user.username)}`)
        .then((d) => setPast(d.pastLives ?? [])).catch(() => setPast('failed'));
      apiFetch('/api/creators/me')
        .then((d) => { setPrime(primeHourOf(d.creator)); setCreatorId(d.creator.id); }).catch(() => setPrime('failed'));

      // What comes first on the screen needs both of these.
      const [dash, sched] = await Promise.all([
        apiFetch<{ stats: { recentStreams: RecentStream[] } }>('/api/creators/dashboard'),
        apiFetch<{ streams: any[] }>('/api/streams?status=SCHEDULED&limit=50'),
      ]);
      setBooked((sched.streams ?? []).map(toShow).find((s) => s.creator.userId === user.id && showState(s) !== 'missed') ?? null);
      setRecent(dash.stats?.recentStreams ?? []);
      setMe(user);
    } catch (err: any) {
      // Only a real refusal means signed out; a slow server does not.
      if (err?.statusCode === 401) { localStorage.removeItem('token'); router.push('/auth/login'); return; }
      setFailed(true);
    }
  }, [router]);
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; load(); } }, [load]);

  const back = (
    <button type="button" onClick={() => goBack('/profile')} aria-label="Back" className="top-action -ml-2.5 flex-none">
      <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
    </button>
  );
  const frame = (children: React.ReactNode) => (
    <main className="under-notch mx-auto min-h-screen max-w-[430px] bg-ground text-primary" style={{ paddingBottom: 'calc(var(--tabbar-h) + 24px)' }}>
      <Head><title>Your shows - Be With Me</title></Head>
      {children}
    </main>
  );

  if (failed) {
    return frame(
      <div className="px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        {back}
        <EmptyLine title="Can't load your shows" detail="Check your connection and try again." action={{ label: 'Try again', onClick: load, gold: true }} />
      </div>,
    );
  }
  if (!me || !recent) return frame(<div role="status" aria-label="Loading" className="h-[430px] rounded-b-[28px] bg-ink-900" />);

  const live = recent.find((s) => s.status === 'LIVE');
  const last = recent.find((s) => s.startedAt && s.endedAt && (s.status === 'ENDED' || s.status === 'ARCHIVED') && Date.now() - Date.parse(s.endedAt) < 48 * HOUR);
  const due = !!booked && showState(booked) !== 'upcoming';
  const goLive = () => router.push('/dashboard/go-live');

  async function endShow() {
    if (!live || ending) return;
    setEnding(true); setEndError('');
    try {
      await apiFetch(`/api/streams/${live.id}/end`, { method: 'POST' });
      setSheet(null);
      await load();
    } catch {
      setEndError("Your show didn't end. Try again.");
    }
    setEnding(false);
  }

  // One next step, by what is most pressing.
  const next = live ? (
    <section aria-label="Your show is live" className="rounded-b-[28px] bg-ink-900 px-4 pb-5" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
      {back}
      <LiveTag className="mt-8" />
      <h1 className="t-h1 mt-3 break-words">{live.title || 'Your show is live'}</h1>
      <div className="mt-3"><LiveStreamMetrics streamId={live.id} /></div>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" onClick={() => setSheet('end')} className="q-btn q-btn-quiet q-btn-lg flex-1">End show</button>
        <button type="button" onClick={() => router.push(`/stream/${live.id}`)} className="q-btn q-btn-gold q-btn-lg flex-1">See your room</button>
      </div>
    </section>
  ) : booked && (due || !last) ? (
    <BookedShow show={booked} onGoLive={goLive} top={<div className="flex items-center gap-1">{back}<h1 className="t-h2">Your next show</h1></div>} />
  ) : last && !planning ? (
    <AfterShow streamId={last.id} creatorId={creatorId} top={back} next={booked} onSetNext={() => { setPlanning(true); window.scrollTo(0, 0); }} />
  ) : (
    <ScheduleEditor
      heading="Pick your night"
      leading={planning ? (
        <button type="button" onClick={() => setPlanning(false)} aria-label="Back" className="top-action flex-none"><ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} /></button>
      ) : <span className="block pl-2.5">{back}</span>}
      onScheduled={(s) => { setBooked({ ...s, creator: { ...s.creator, userId: me.id } }); setPlanning(false); window.scrollTo(0, 0); }}
    />
  );

  return frame(
    <>
      {next}
      <nav aria-label="Your tools" className="px-4 pt-4">
        {!live && !due && <Row title="Go live now" href="/dashboard/go-live" />}
        <Row title="Recordings" detail={past === 'failed' ? "Can't load these right now." : undefined}
          value={Array.isArray(past) && past.length ? past.length : undefined} onClick={() => setSheet('recordings')} />
        <Row title="Earnings" detail={available === 'failed' ? "Can't load your balance right now." : undefined}
          value={available && available !== 'failed' ? `${available} available` : undefined} href="/dashboard/earnings" />
        {away && <Row title="Gifts while you were away" value={awayTotal(away)} onClick={() => setSheet('away')} />}
        {week && <Row title="Say thank you" detail="A card with this week's names on it." onClick={() => setSheet('thanks')} />}
        <Row title="Tell your followers" onClick={() => setSheet('announce')} />
        <Row title="Members" href="/dashboard/subscriptions" />
        <Row title="Playbook" href="/dashboard/playbook" />
        <Row title="Analytics" href="/dashboard/analytics" />
        <Row title="Double Impact" detail={prime === 'failed' ? "Can't load this right now." : undefined}
          value={prime && prime !== 'failed' ? primeHourLabel(prime) : undefined} onClick={prime && prime !== 'failed' ? () => setSheet('impact') : undefined} />
      </nav>

      <GlassBottomSheet open={sheet === 'recordings'} onClose={() => setSheet(null)} title="Recordings" maxHeight="80vh">
        {past === undefined ? <p role="status" className="py-4 text-body text-secondary">Loading</p>
          : past === 'failed' ? <EmptyLine title="Can't load your recordings" detail="Close this and try again in a moment." />
            : !past.length ? <EmptyLine title="No recordings yet" detail="When a show has ended and its recording is ready, it shows up here." />
              : past.map((p) => (
                <Row key={p.id} title={p.title || 'Untitled'} detail={wasLiveLabel(p.endedAt)} href={`/replay/${p.id}`}
                  leading={p.thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.thumbUrl} alt="" className="h-[60px] w-11 flex-none rounded-[10px] bg-ink-800 object-cover" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                  ) : undefined} />
              ))}
      </GlassBottomSheet>
      <GlassBottomSheet open={sheet === 'away'} onClose={() => setSheet(null)} title="While you were away" maxHeight="80vh">
        {away && <AwayGiftsCard data={away} />}
      </GlassBottomSheet>
      <GlassBottomSheet open={sheet === 'thanks'} onClose={() => setSheet(null)} title="Say thank you" maxHeight="90vh">
        {week && <ThankYouCard username={me.username} displayName={me.displayName} wall={week} />}
      </GlassBottomSheet>
      <GlassBottomSheet open={sheet === 'announce'} onClose={() => setSheet(null)} title="Tell your followers" maxHeight="80vh">
        <AnnounceCard onDone={() => setSheet(null)} />
      </GlassBottomSheet>
      <GlassBottomSheet open={sheet === 'impact'} onClose={() => setSheet(null)} title="Double Impact" maxHeight="80vh">
        {prime && prime !== 'failed' && <DoubleImpactSetting value={prime} onChange={setPrime} />}
      </GlassBottomSheet>
      <GlassBottomSheet open={sheet === 'end'} onClose={() => setSheet(null)} title="End your show?" locked={ending}>
        <p className={`pb-5 text-body ${endError ? 'text-live' : 'text-secondary'}`} role={endError ? 'alert' : undefined}>{endError || 'It ends for everyone in the room.'}</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => setSheet(null)} className="q-btn q-btn-quiet q-btn-lg flex-1">Keep going</button>
          <button type="button" onClick={endShow} aria-busy={ending || undefined} className="q-btn q-btn-live q-btn-lg flex-1">{ending ? 'Ending' : 'End show'}</button>
        </div>
      </GlassBottomSheet>
    </>,
  );
}
