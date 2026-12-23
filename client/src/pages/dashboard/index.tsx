import dynamic from 'next/dynamic';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { AfterShow } from '@/components/creator/AfterShow';
import { AnnounceCard } from '@/components/creator/AnnounceCard';
import { EarningsBreakdown } from '@/components/creator/EarningsBreakdown';
import { ScheduleEditor } from '@/components/creator/ScheduleEditor';
import { BookedShow } from '@/components/creator/YesPlaces';
import { GiftArt } from '@/components/gift/GiftArt';
import AwayGiftsCard, { awayTotal, useAwayGifts } from '@/components/gift/AwayGiftsCard';
import DoubleImpactSetting, { primeHourLabel, primeHourOf, type PrimeHour } from '@/components/gift/DoubleImpactSetting';
import ThankYouCard, { useGiftWeek } from '@/components/gift/ThankYouCard';
import { HelperButton } from '@/components/helper/HelperButton';
import { PlayKeys } from '@/components/studio/PlayKeys';
import { ToolKeys, type ToolKey } from '@/components/studio/ToolKeys';
import { useGiftTable } from '@/components/studio/useGiftTable';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { LiveTag } from '@/components/ui/LiveTag';
import { LiveStreamMetrics } from '@/components/ui/LiveStreamMetrics';
import { Row } from '@/components/ui/Row';
import { goBack } from '@/lib/back';
import { moneyOf, type MoneyIn } from '@/lib/creatorMoney';
import { dollars } from '@/lib/money';
import { giftHue, personHue } from '@/lib/hue';
import { showState, toShow, wasLiveLabel, type Show } from '@/lib/shows';
import { countWords } from '@/lib/studio/pieces';
import { apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';

const GiftTable = dynamic(() => import('@/components/studio/GiftTable'), { ssr: false });
const EmptyTable = dynamic(() => import('@/components/studio/GiftTable').then((m) => m.EmptyTable), { ssr: false });
const GiftCalculator = dynamic(() => import('@/components/studio/GiftCalculator'), { ssr: false });
const CountUp = dynamic(() => import('@/components/studio/CountUp'), { ssr: false });
const HelperSheet = dynamic(() => import('@/components/helper/HelperSheet'), { ssr: false });
const PracticeTray = dynamic(() => import('@/components/studio/PracticeTray'), { ssr: false });

interface Me { id: string; username: string; displayName: string; role: string }
interface RecentStream { id: string; title: string; status: string; startedAt: string | null; endedAt: string | null }
interface PastLive { id: string; title: string; endedAt: string; free: boolean; thumbUrl: string | null }
type Sheet = 'recordings' | 'away' | 'thanks' | 'announce' | 'impact' | 'end' | 'earned' | 'count' | 'calc' | 'practice' | 'helper' | null;

const HOUR = 3_600_000;

export default function Dashboard() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);
  const [recent, setRecent] = useState<RecentStream[] | null>(null);
  const [booked, setBooked] = useState<Show | null>(null);
  // Each figure is a value, 'failed', or undefined while it loads. Never a stand-in zero.
  const [balance, setBalance] = useState<MoneyIn | 'failed'>();
  const [past, setPast] = useState<PastLive[] | 'failed'>();
  const [prime, setPrime] = useState<PrimeHour | 'failed'>();
  const [creatorId, setCreatorId] = useState('');
  const [sheet, setSheet] = useState<Sheet>(null);
  const [planning, setPlanning] = useState(false); // "Set the next one", from the recap
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState('');

  const creator = !!me;
  const table = useGiftTable(creator);
  const [only, setOnly] = useState<string | null>(null); // one kind on the table
  const [held, setHeld] = useState<string | null>(null); // the gift in the hand
  const [used, setUsed] = useState<Sheet[]>([]); // play sheets opened so far: they keep what is in them
  const nextRef = useRef<HTMLDivElement>(null);
  const [short, setShort] = useState(false);
  useEffect(() => setShort(window.innerHeight < 740), []);
  const away = useAwayGifts(creator);
  const week = useGiftWeek(me?.username);

  const load = useCallback(async () => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    setFailed(false);
    try {
      const { user } = await apiFetch<{ user: Me }>('/api/auth/me');
      if (user.role !== 'CREATOR' && user.role !== 'ADMIN') { router.replace('/become-creator'); return; }

      apiFetch('/api/threads/payouts')
        .then(setBalance).catch(() => setBalance('failed'));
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
      <Head><title>Your studio - Be With Me</title></Head>
      {children}
    </main>
  );

  if (failed) {
    return frame(
      <div className="px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        {back}
        <EmptyLine title="Can't load your studio" detail="Check your connection and try again." action={{ label: 'Try again', onClick: load, gold: true }} />
      </div>,
    );
  }
  if (!me || !recent) return frame(<div role="status" aria-label="Loading" data-hue={personHue(getStoredUser()?.username)} className="on-deep h-[400px] rounded-b-[28px]" />);

  const live = recent.find((s) => s.status === 'LIVE');
  const last = recent.find((s) => s.startedAt && s.endedAt && (s.status === 'ENDED' || s.status === 'ARCHIVED') && Date.now() - Date.parse(s.endedAt) < 48 * HOUR);
  const due = !!booked && showState(booked) !== 'upcoming';
  const goLive = () => router.push('/dashboard/go-live');
  // The page scrolls on <body>, so ask the element, not the window.
  const toNext = () => requestAnimationFrame(() => nextRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));

  async function endShow() {
    if (!live || ending) return;
    setEnding(true); setEndError('');
    try {
      await apiFetch(`/api/streams/${live.id}/end`, { method: 'POST' });
      setSheet(null);
      await Promise.all([load(), table.load()]); // the gifts and the money come from the table
    } catch {
      setEndError("Your show didn't end. Try again.");
    }
    setEnding(false);
  }

  // One next step, by what is most pressing.
  const next = live ? (
    <section aria-label="Your show is live" data-hue={personHue(me.username)} className="on-deep rounded-b-[28px] px-4 pb-5" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
      {back}
      <LiveTag className="mt-4" />
      <h1 className="t-h1 mt-3 break-words">{live.title || 'Your show is live'}</h1>
      <div className="mt-3"><LiveStreamMetrics streamId={live.id} onGifts={table.load} /></div>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" onClick={() => setSheet('end')} className="q-btn q-btn-quiet q-btn-lg flex-1">End show</button>
        <button type="button" onClick={() => router.push(`/stream/${live.id}`)} className="q-btn q-btn-gold q-btn-lg flex-1">See your room</button>
      </div>
    </section>
  ) : booked && (due || !last) ? (
    <BookedShow show={booked} onGoLive={goLive} inset={!due} top={due ? <div className="flex items-center gap-1">{back}<h1 className="t-h2">Your next show</h1></div> : undefined} />
  ) : last && !planning ? (
    <AfterShow compact streamId={last.id} creatorId={creatorId} next={booked} onEarned={creatorId ? () => setSheet('earned') : undefined} onSetNext={() => { setPlanning(true); toNext(); }} />
  ) : (
    <ScheduleEditor
      inset
      heading="Pick your night"
      leading={planning && (
        <button type="button" onClick={() => setPlanning(false)} aria-label="Back" className="top-action flex-none"><ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} /></button>
      )}
      onScheduled={(s) => { setBooked({ ...s, creator: { ...s.creator, userId: me.id } }); setPlanning(false); toNext(); }}
    />
  );

  // The table's own answer when there is one: then the gifts and the money are from the same moment.
  const gifts = table.data && table.data !== 'failed' ? table.data.received : null;
  const source = table.data && table.data !== 'failed' ? table.data.money : balance;
  const money = source && source !== 'failed' ? moneyOf(source) : null;
  const hue = personHue(me.username);
  const first = !!live || due; // what is happening now comes before everything
  const tall = short ? 180 : 236;
  const onTable = only && gifts ? gifts.filter((g) => g.type === only) : gifts;
  const play = (s: Sheet) => { setUsed((u) => (u.includes(s) ? u : [...u, s])); setSheet(s); };

  const studio = (
    <section aria-label="Your gifts">
      <div data-hue={held ? giftHue(held) : hue} className={`on-field rounded-b-[28px] transition-colors duration-200 ${first ? 'mt-3 rounded-t-[28px] pt-2' : ''}`} style={first ? undefined : { paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        <div className="flex min-h-[44px] items-center gap-1 px-4">
          {!first && back}
          {first ? <h2 className="t-h2 flex-1">Your studio</h2> : <h1 className="t-h2 flex-1">Your studio</h1>}
          {!live && !due && <Link href="/dashboard/go-live" className="q-btn q-btn-quiet">Go live</Link>}
        </div>
        {money && gifts && !gifts.length && !money.available && !money.held ? <div className="h-5" /> : money ? (
          <Link href="/dashboard/earnings" aria-label={`Available $${money.availableUsd}.${money.held > 0 ? ` On hold $${money.heldUsd}.` : ''} Open Earnings.`} className="flex min-h-[84px] flex-wrap items-end gap-x-7 gap-y-3 px-4 pt-4 active:opacity-85">
            <Figure value={money.availableUsd} label="Available" green />
            {money.held > 0 && <Figure value={money.heldUsd} label="On hold" />}
          </Link>
        ) : (
          <p role="status" className="min-h-[84px] px-4 pt-4 text-body">{source === 'failed' ? "Can't load your balance right now. Your money is safe." : <span className="sr-only">Loading</span>}</p>
        )}
        {table.data === 'failed' ? (
          <div className="flex flex-col items-start justify-center gap-3 px-4" style={{ height: tall }}>
            <p className="t-h2">Can&apos;t load your gifts right now</p>
            <button type="button" onClick={table.retry} className="q-btn q-btn-quiet">Try again</button>
          </div>
        ) : !gifts ? <div role="status" aria-label="Loading your gifts" style={{ height: tall }} />
          : (
            <div style={{ height: tall }}>
              {gifts.length ? <GiftTable key={only ?? 'all'} gifts={onTable!} height={tall} onHold={setHeld} paused={!!sheet} /> : <EmptyTable height={tall} />}
            </div>
          )}
      </div>
      <HelperButton onClick={() => play('helper')} />
      {!!gifts?.length && (
        <div role="group" aria-label="Every gift you've been sent. Pick one to see only that kind." className="scrollbar-hide flex gap-2 overflow-x-auto px-4 pt-3">
          {gifts.map((g) => (
            <button key={g.type} type="button" aria-pressed={only === g.type} onClick={() => setOnly((o) => (o === g.type ? null : g.type))}
              className={`flex h-12 flex-none items-center gap-1.5 rounded-full pl-1.5 pr-4 text-body font-semibold tabular-nums active:opacity-60 ${only === g.type ? 'bg-[#F7F5FA] text-[#07060E]' : 'bg-ink-800'}`}>
              <GiftArt id={g.type} size={40} />{countWords(g.type, g.count)}
            </button>
          ))}
        </div>
      )}
      <PlayKeys hue={hue} onCount={gifts?.length ? () => play('count') : undefined} onCalculator={() => play('calc')} onPractice={() => play('practice')} />
    </section>
  );

  const cant = "Can't load right now";
  const keys: ToolKey[] = [
    ...(away ? [{ id: 'away', name: 'Gifts while you were away', hue: 'plum', value: awayTotal(away), onClick: () => setSheet('away'), wide: true, art: 'heart' } as ToolKey] : []),
    { id: 'earnings', name: 'Earnings', hue: 'green', value: money ? `${dollars(money.availableUsd)} available` : source === 'failed' ? cant : undefined, href: '/dashboard/earnings' },
    ...(!live && !due ? [{ id: 'live', name: 'Go live now', hue: 'ember', href: '/dashboard/go-live', art: 'spotlight' } as ToolKey] : []),
    { id: 'recordings', name: 'Recordings', hue: 'blue', value: past === 'failed' ? cant : past?.length || undefined, onClick: () => setSheet('recordings') },
    ...(week ? [{ id: 'thanks', name: 'Say thank you', hue: 'pink', value: "This week's names", onClick: () => setSheet('thanks'), art: 'rose' } as ToolKey] : []),
    { id: 'tell', name: 'Tell your followers', hue: 'teal', onClick: () => setSheet('announce') },
    { id: 'members', name: 'Members', hue: 'plum', href: '/dashboard/subscriptions' },
    { id: 'playbook', name: 'Playbook', hue: 'ember', href: '/dashboard/playbook' },
    { id: 'analytics', name: 'Analytics', hue: 'blue', href: '/dashboard/analytics' },
    { id: 'impact', name: 'Double Impact', hue: 'pink', value: prime === 'failed' ? cant : prime ? primeHourLabel(prime) : undefined, onClick: prime && prime !== 'failed' ? () => setSheet('impact') : undefined, art: 'fireworks' },
  ];

  return frame(
    <>
      {!first && studio}
      <div ref={nextRef} style={{ scrollMarginTop: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}>{next}</div>
      {first && studio}
      <ToolKeys keys={keys} />

      {used.includes('count') && <CountUp open={sheet === 'count'} onClose={() => setSheet(null)} hue={hue} table={table.data} onRetry={table.retry} />}
      {used.includes('calc') && <GiftCalculator open={sheet === 'calc'} onClose={() => setSheet(null)} hue={hue} gifts={gifts ?? []} rate={money?.rate} />}
      {used.includes('practice') && <PracticeTray open={sheet === 'practice'} onClose={() => setSheet(null)} hue={hue} />}
      {used.includes('helper') && (
        <HelperSheet open={sheet === 'helper'} onClose={() => setSheet(null)} name={me.displayName} money={money} moneyFailed={source === 'failed'} onRetryMoney={table.retry} liveId={live?.id}
          onBooked={(s) => setBooked((b) => (b?.scheduledFor && showState(b) !== 'missed' && b.scheduledFor < s.scheduledFor! ? b : { ...s, creator: { ...s.creator, userId: me.id, username: me.username, displayName: me.displayName } }))} />
      )}
      <GlassBottomSheet open={sheet === 'earned'} onClose={() => setSheet(null)} title={last?.title || 'This show'} maxHeight="86vh">
        {last && creatorId && <EarningsBreakdown streamId={last.id} creatorId={creatorId} hue={hue} />}
      </GlassBottomSheet>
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

function Figure({ value, label, green }: { value: string; label: string; green?: boolean }) {
  return (
    <span className="min-w-0">
      <span className={`t-show block ${green ? 'text-[54px] text-[#3DE07A]' : 'text-[48px]'}`}>{dollars(value)}</span>
      <span className="mt-2 block text-body">{label}</span>
    </span>
  );
}
