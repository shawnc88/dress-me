import Head from 'next/head';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Check, ChevronLeft, Minus, SlidersHorizontal, SwitchCamera, X } from 'lucide-react';
import { BirthDateSheet } from '@/components/age/BirthDateSheet';
import { AfterShow } from '@/components/creator/AfterShow';
import { HostRoom, type SuiteActions } from '@/components/creator/HostRoom';
import { ScheduleEditor, ShowOptionsSheet, TitleField, type ShowOptions } from '@/components/creator/ScheduleEditor';
import { BookedShow, shareLink, useShare } from '@/components/creator/YesPlaces';
import { Stage } from '@/components/stage/Stage';
import { DevicePreview, type PreviewChecks, type PreviewProblem } from '@/components/video/DevicePreview';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { goBack } from '@/lib/back';
import { ageStepFor, ageStepForStatus, type AgeStatus, type AgeStep } from '@/lib/birthDate';
import { takeTitle } from '@/lib/helper/handoff';
import { toShow, type Show } from '@/lib/shows';
import { apiFetch } from '@/utils/api';
import type { CameraNews, CameraWord } from '@/lib/cameraDrop';
import { haptic } from '@/utils/native';

const loadPublisher = () => import('@/components/video/BrowserPublisher').then((m) => m.BrowserPublisher);
const BrowserPublisher = dynamic(loadPublisher, { ssr: false });

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// form: picking a time. preview: camera on, only the creator sees it.
type Step = 'form' | 'preview' | 'live' | 'ended' | 'scheduled';
type Facing = 'user' | 'environment';

/** Time to start this booked show: half an hour early to 90 minutes late. */
function isDue(show: Show): boolean {
  const left = Date.parse(show.scheduledFor ?? '') - Date.now();
  return left < 30 * 60_000 && left > -90 * 60_000;
}

export default function GoLive() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [age, setAge] = useState<AgeStep | null>(null);
  const startAfterAge = useRef(false); // Go live was tapped and refused, so carry on with it after the answer
  // From the notification that a show in streaming software was turned away. The question
  // comes off the address at once, and is not put to someone who has answered.
  const fromNotice = router.query.birthday === '1';
  useEffect(() => {
    if (!fromNotice) return;
    const { birthday, ...query } = router.query;
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
    const ask = (step: AgeStep | null) => { startAfterAge.current = false; setAge(step); };
    apiFetch<{ status: AgeStatus }>('/api/age').then(({ status }) => ask(ageStepForStatus(status))).catch(() => ask('ask'));
  }, [fromNotice]); // eslint-disable-line react-hooks/exhaustive-deps

  const [title, setTitle] = useState('');
  // Said to the studio helper on the way here.
  useEffect(() => { const t = takeTitle(); if (t) setTitle(t); }, []);
  const [options, setOptions] = useState<ShowOptions>({ category: '', description: '' });
  const [facing, setFacing] = useState<Facing>('user');
  const [step, setStep] = useState<Step>('preview');
  const [cameFromSetUp, setCameFromSetUp] = useState(false);

  // "Schedule a show", and "Teach a class", land on the poster.
  const asClass = router.query.mode === 'class';
  useEffect(() => {
    if (router.isReady && (asClass || router.query.schedule === '1')) setStep('form');
  }, [router.isReady, asClass, router.query.schedule]);

  const [ending, setEnding] = useState(false);
  const [streamId, setStreamId] = useState('');
  const [streamCreatorId, setStreamCreatorId] = useState('');
  const [show, setShow] = useState<Show | null>(null);
  const [scheduled, setScheduled] = useState<Show | null>(null);
  const [livekitToken, setLivekitToken] = useState('');
  const [livekitWsUrl, setLivekitWsUrl] = useState('');
  const [streamStatus, setStreamStatus] = useState('idle');
  const [startFailed, setStartFailed] = useState(false);
  const [suiteOpen, setSuiteOpen] = useState(false);
  const [suiteBusy, setSuiteBusy] = useState(false);
  const [suiteMaxGuests, setSuiteMaxGuests] = useState(3);

  const loadMe = useCallback(() => {
    const t = localStorage.getItem('token');
    if (!t) { router.push('/auth/login'); return; }
    setToken(t);
    setLoading(true);
    setLoadFailed(false);
    apiFetch<{ user: any }>('/api/auth/me')
      .then((data) => setUser(data.user))
      // Only a real refusal means signed out; a slow server does not.
      .catch((err) => { if (err?.statusCode === 401 || err?.statusCode === 403) router.push('/auth/login'); else setLoadFailed(true); })
      .finally(() => setLoading(false));
  }, [router]);
  useEffect(() => { loadMe(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const isCreator = user?.role === 'CREATOR' || user?.role === 'ADMIN';

  // Have the broadcast code ready before the button is tapped.
  useEffect(() => { if (isCreator) loadPublisher().catch(() => {}); }, [isCreator]);

  // ── What the set-up screen says about this creator. Unknown stays unknown. ──
  const [practised, setPractised] = useState<boolean | null>(null); // has done a show of 3 minutes or more
  const [followers, setFollowers] = useState<number | null>(null);
  const [booked, setBooked] = useState<Show | null>(null); // a show due about now: its people said yes
  useEffect(() => {
    if (!isCreator || !user) return;
    apiFetch<{ streams: any[] }>('/api/engagement/earnings-summary')
      .then((d) => setPractised((d.streams ?? []).some((s) => s.startedAt && s.endedAt && Date.parse(s.endedAt) - Date.parse(s.startedAt) >= 3 * 60_000)))
      .catch(() => setPractised(true));
    apiFetch<{ user: any }>(`/api/users/profile/${encodeURIComponent(user.username)}`)
      .then((d) => setFollowers(typeof d.user?.followerCount === 'number' ? d.user.followerCount : null))
      .catch(() => {});
    apiFetch<{ streams: any[] }>('/api/streams?status=SCHEDULED&limit=50')
      .then((d) => {
        const show = (d.streams ?? []).map(toShow).find((s) => s.creator.userId === user.id && s.scheduledFor
          && Math.abs(Date.parse(s.scheduledFor) - Date.now()) < 90 * 60_000) ?? null;
        setBooked(show);
        if (show && isDue(show)) setTitle((t) => t || show.title);
      })
      .catch(() => {});
  }, [isCreator, user]);

  // The app was closed in the middle of a show, and the show is still on.
  const [onAir, setOnAir] = useState<Show | null>(null);
  useEffect(() => {
    if (!isCreator) return;
    apiFetch<{ stream: any }>('/api/streams/mine/on-air').then((d) => setOnAir(d.stream ? toShow(d.stream) : null)).catch(() => {});
  }, [isCreator]);

  const [noPicture, setNoPicture] = useState<{ endsAt: number; ours: boolean } | null>(null); // the server is counting

  /** It is over without this screen ending it. Leaving the camera reports back; there is nothing left to end. */
  function itEnded() {
    endedRef.current = true;
    setSuiteOpen(false);
    setStep('ended');
  }

  // Poll stream status when live
  useEffect(() => {
    if (!streamId || step !== 'live') return;
    const read = async () => {
      try {
        const data = await apiFetch<{ streamStatus: string; camera?: CameraNews | null }>(`/api/streams/${streamId}/status`);
        // The show ended without this screen: the broadcast was gone too long,
        // or it was ended elsewhere. Nobody can come in, so don't stay on air.
        if (data.streamStatus === 'ENDED' || data.streamStatus === 'ARCHIVED') {
          itEnded();
          return;
        }
        setStreamStatus(data.streamStatus);
        setNoPicture(data.camera ? { endsAt: Date.now() + data.camera.endsInMs, ours: data.camera.why === 'picture' } : null);
      } catch {}
    };
    const interval = setInterval(read, 5000);
    const back = () => { if (!document.hidden) read(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', back); };
  }, [streamId, step]);

  /** True when a refusal is about age: the sheet explains it instead of the error line. */
  function askedForAge(data: any): boolean {
    const step = ageStepFor(data?.error?.code);
    if (step) { startAfterAge.current = true; setAge(step); }
    return !!step;
  }

  async function goLive() {
    if (!token || !title.trim() || creating) return;
    setCreating(true);
    setError('');
    setStartFailed(false);
    haptic('medium');

    try {
      // 1. The booked show, when it is time for it: its page and everyone who
      //    asked to be reminded are waiting there. Otherwise a new Mux stream.
      const due = booked && isDue(booked) ? booked : null;
      let made: Show;
      if (due) {
        made = { ...due, title: title.trim() };
      } else {
        const res = await fetch(`${API_URL}/api/streams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            title: title.trim(),
            description: options.description.trim() || undefined,
            category: options.category || undefined,
            ingestMode: 'rtmp',
          }),
        });
        const data = await res.json();
        if (!res.ok && askedForAge(data)) return;
        if (!res.ok) throw new Error((res.status < 500 && data.error?.message) || "Your show didn't start. Try again.");
        made = toShow(data.stream);
      }

      // 2. Get LiveKit publisher token
      const tokenRes = await fetch(`${API_URL}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ streamId: made.id }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok && askedForAge(tokenData)) return;
      if (!tokenRes.ok) throw new Error((tokenRes.status < 500 && tokenData.error?.message) || "The camera couldn't connect. Try again.");

      endedRef.current = false;
      startedRef.current = false;
      setStreamId(made.id);
      setStreamCreatorId(made.creator.creatorId);
      setShow({
        ...made,
        creator: { creatorId: made.creator.creatorId, userId: user.id, username: user.username, displayName: user.displayName || user.username, avatarUrl: user.avatarUrl ?? null },
      });
      setLivekitToken(tokenData.token);
      setLivekitWsUrl(tokenData.wsUrl);
      setStreamStatus('idle');
      setNoPicture(null);
      setStep('live');
    } catch (err: any) {
      setError(err?.name === 'TypeError' ? "Can't reach Be With Me. Check your connection and try again." : err.message);
    } finally {
      setCreating(false);
    }
  }

  // Called by BrowserPublisher AFTER tracks are confirmed published + propagation
  const handleTracksReady = useCallback(async () => {
    if (!token || !streamId) return;
    setError('');
    setStartFailed(false);
    try {
      const res = await fetch(`${API_URL}/api/streams/${streamId}/live`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title: show?.title || undefined }),
      });
      const data = await res.json();
      if (res.status === 409) itEnded();
      else if (!res.ok) { setError(data.error?.message || "Your show didn't start."); setStartFailed(true); }
      else startedRef.current = true;
    } catch {
      setError("Your show didn't start. Check your connection.");
      setStartFailed(true);
    }
  }, [token, streamId, show?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const freshToken = useCallback(
    () => apiFetch<{ token: string }>('/api/livekit/token', { method: 'POST', body: JSON.stringify({ streamId }) }).then((d) => d.token),
    [streamId],
  );
  const sayCamera = useCallback(
    (state: CameraWord, told: boolean) => apiFetch(`/api/streams/${streamId}/camera`, { method: 'POST', body: JSON.stringify({ state, told }) })
      .catch((err) => { if (err?.statusCode !== 404) throw err; }), // a server too old to ask
    [streamId],
  );

  const [returning, setReturning] = useState(false);
  async function goBackOn(on: Show) {
    setReturning(true);
    setError('');
    try {
      const pass = await apiFetch<{ token: string; wsUrl: string }>('/api/livekit/token', { method: 'POST', body: JSON.stringify({ streamId: on.id }) });
      endedRef.current = false;
      startedRef.current = true;
      setStreamId(on.id);
      setStreamCreatorId(on.creator.creatorId);
      setShow(on);
      setLivekitToken(pass.token);
      setLivekitWsUrl(pass.wsUrl);
      setStreamStatus('LIVE');
      setNoPicture(null);
      setOnAir(null);
      setStep('live');
    } catch (err: any) {
      if (err?.statusCode === 409) { setOnAir(null); setError('Your last show has ended.'); }
      else setError("That didn't work. Check your connection and try again.");
    } finally {
      setReturning(false);
    }
  }
  async function endOnAir(on: Show) {
    setReturning(true);
    setError('');
    try {
      await apiFetch(`/api/streams/${on.id}/end`, { method: 'POST' });
      setStreamId(on.id);
      setStreamCreatorId(on.creator.creatorId);
      setOnAir(null);
      setStep('ended');
    } catch {
      setError("That didn't work. Check your connection and try again.");
    } finally {
      setReturning(false);
    }
  }

  // Ending also closes the connection, which reports back here: end once.
  const endedRef = useRef(false);
  const startedRef = useRef(false); // the server has the picture on its way out
  async function endStream() {
    if (!token || !streamId || ending || endedRef.current) return;
    endedRef.current = true;
    // A booked show that never got going is still booked: people are waiting for it.
    if (!startedRef.current && streamStatus !== 'LIVE' && booked?.id === streamId) {
      setStreamId('');
      setShow(null);
      setLivekitToken('');
      setStartFailed(false);
      setError("Your show didn't start. It's still booked, so you can try again.");
      setStep('preview');
      return;
    }
    setEnding(true);
    try {
      await fetch(`${API_URL}/api/streams/${streamId}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
    } catch {}
    setEnding(false);
    setSuiteOpen(false);
    setStep('ended');
  }

  // A weekly show books its next night by itself a moment after this one ends.
  const [following, setFollowing] = useState<Show | null>(null);
  useEffect(() => {
    if (step !== 'ended' || !user) return;
    let live = true;
    let t: ReturnType<typeof setTimeout>;
    let tries = 0;
    setFollowing(null);
    const read = () => apiFetch<{ streams: any[] }>('/api/streams?status=SCHEDULED&limit=50')
      .then((d) => (d.streams ?? []).map(toShow)
        .filter((s) => s.creator.userId === user.id && s.id !== streamId && Date.parse(s.scheduledFor ?? '') > Date.now())
        .sort((a, b) => Date.parse(a.scheduledFor!) - Date.parse(b.scheduledFor!))[0] ?? null)
      .catch(() => null)
      .then((found) => {
        if (!live) return;
        if (found) setFollowing(found);
        else if (++tries < 4) t = setTimeout(read, 3000);
      });
    read();
    return () => { live = false; clearTimeout(t); };
  }, [step, user, streamId]);

  function startOver(to: Step) {
    setStreamId('');
    setShow(null);
    setBooked((b) => (b?.id === streamId ? null : b)); // it has happened
    setLivekitToken('');
    setTitle('');
    setOptions({ category: '', description: '' });
    setError('');
    setStartFailed(false);
    setStreamStatus('idle');
    setCameFromSetUp(false);
    setStep(to);
    window.scrollTo(0, 0);
  }

  // ── People on camera ──
  const suite: SuiteActions = {
    open: suiteOpen,
    maxGuests: suiteMaxGuests,
    busy: suiteBusy,
    start: async () => {
      setSuiteBusy(true);
      setError('');
      try {
        const data = await apiFetch(`/api/streams/${streamId}/suite/open`, {
          method: 'POST',
          body: JSON.stringify({ maxGuests: 3, isPublic: false, minTier: 'SUPPORTER' }),
        });
        setSuiteOpen(true);
        setSuiteMaxGuests(data.suite?.maxGuests || 3);
      } catch (err: any) {
        console.error('[Suite] Open failed:', err);
        setError(err?.statusCode ? err.message : "That didn't open. Check your connection and try again.");
      } finally {
        setSuiteBusy(false);
      }
    },
    close: async () => {
      setError('');
      try {
        await apiFetch(`/api/streams/${streamId}/suite/end`, { method: 'POST' });
        setSuiteOpen(false);
      } catch (err: any) {
        console.error('[Suite] Close failed:', err);
        setError(err?.statusCode ? err.message : "That didn't close. Try again.");
      }
    },
  };

  const [noLive, setNoLive] = useState(false);
  // The Mac build of the app has no live audio or video. Say so up front.
  useEffect(() => {
    setNoLive(typeof window.RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia);
  }, []);

  const back = (onPress: () => void) => (
    <button type="button" onClick={onPress} aria-label="Back" className="top-action flex-none">
      <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
    </button>
  );
  const head = <Head><title>{step === 'form' || step === 'scheduled' ? 'Schedule a show - Be With Me' : 'Go live - Be With Me'}</title></Head>;

  if (loading || (!user && !loadFailed) || !router.isReady) {
    return <div className="min-h-screen bg-ground" role="status" aria-label="Loading">{head}</div>;
  }

  if (loadFailed || !isCreator) {
    return (
      <main className="under-notch mx-auto min-h-screen max-w-[430px] bg-ground px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        {head}
        <div className="-ml-2.5">{back(() => goBack('/studio'))}</div>
        <h1 className="t-h1 mt-6">{loadFailed ? "Can't reach Be With Me" : 'Set up your creator page first'}</h1>
        <p className="mt-2 text-body text-secondary">
          {loadFailed ? 'Check your connection and try again.' : 'It takes about a minute. Then you can go live or schedule a show.'}
        </p>
        {loadFailed ? (
          <button type="button" onClick={loadMe} className="q-btn q-btn-gold q-btn-lg mt-6 w-full">Try again</button>
        ) : (
          <button type="button" data-guide="live-become-creator" onClick={() => router.push('/become-creator')} className="q-btn q-btn-gold q-btn-lg mt-6 w-full">Set up my page</button>
        )}
      </main>
    );
  }

  // ── A time for later, and what it looks like once booked ──
  if (step === 'form' || step === 'scheduled') {
    const leave = () => (step === 'form' && cameFromSetUp ? setStep('preview') : step === 'form' ? goBack('/studio') : goBack('/dashboard'));
    return (
      <main className="under-notch mx-auto min-h-screen max-w-[430px] bg-ground" style={{ paddingBottom: 'calc(var(--tabbar-h) + 16px)' }}>
        {head}
        {step === 'scheduled' && scheduled ? (
          <BookedShow
            show={scheduled}
            onGoLive={() => startOver('preview')}
            top={<div className="flex items-center gap-1"><span className="-ml-2.5">{back(leave)}</span><p role="status" className="t-h2">It&apos;s booked</p></div>}
          />
        ) : (
          <ScheduleEditor
            key={asClass ? 'class' : 'show'}
            leading={back(leave)}
            startAsClass={asClass}
            initialTitle={title}
            initialOptions={cameFromSetUp ? options : undefined}
            onScheduled={(s) => { setScheduled(s); setStep('scheduled'); window.scrollTo(0, 0); }}
          />
        )}
      </main>
    );
  }

  if (step === 'ended') {
    return (
      <main className="under-notch mx-auto min-h-screen max-w-[430px] bg-ground" style={{ paddingBottom: 'calc(var(--tabbar-h) + 16px)' }}>
        {head}
        <AfterShow
          streamId={streamId}
          creatorId={streamCreatorId}
          top={<div className="-ml-2.5">{back(() => router.replace('/dashboard'))}</div>}
          next={following}
          onSetNext={() => startOver('form')}
        />
      </main>
    );
  }

  if (step === 'preview' && onAir && !creating) {
    return (
      <main className="fixed inset-0 z-[52] overflow-y-auto bg-ground">
        {head}
        <div className="mx-auto flex min-h-full max-w-[430px] flex-col px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)', paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))' }}>
          <div className="-ml-2.5">{back(() => goBack('/studio'))}</div>
          <div className="my-auto py-6">
            <h1 className="t-h1">Your show is still on</h1>
            <p className="mt-3 text-chat">{onAir.title}</p>
            <p className="mt-2 text-body text-secondary">Go back in to turn your camera on again, and carry on with the same show.</p>
            {error && <p role="alert" className="mt-3 text-body text-live">{error}</p>}
          </div>
          <button type="button" onClick={() => goBackOn(onAir)} disabled={returning} className="q-btn q-btn-gold q-btn-lg w-full">Go back to your show</button>
          <button type="button" onClick={() => endOnAir(onAir)} disabled={returning} className="q-btn q-btn-quiet q-btn-lg mt-2.5 w-full">End show</button>
        </div>
      </main>
    );
  }

  const afterAge = () => {
    setAge(null);
    if (startAfterAge.current) goLive();
  };

  // ── On camera: nothing else on the screen, tab bar included ──
  return (
    <div className="fixed inset-0 z-[52] bg-ground">
      {head}
      {step === 'preview' ? (
        <SetUp
          noLive={noLive}
          title={title}
          onTitle={(v) => { setTitle(v); setError(''); }}
          options={options}
          onOptions={setOptions}
          facing={facing}
          onFacing={setFacing}
          practised={practised}
          followers={followers}
          username={user.username}
          name={user.displayName || user.username}
          creating={creating}
          error={error}
          onError={setError}
          onClose={() => goBack('/studio')}
          onSchedule={() => { setError(''); setCameFromSetUp(true); setStep('form'); window.scrollTo(0, 0); }}
          onGoLive={goLive}
        />
      ) : show && (
        <BrowserPublisher
          token={livekitToken}
          wsUrl={livekitWsUrl}
          facing={facing}
          onTracksReady={handleTracksReady}
          onDisconnect={endStream}
          freshToken={freshToken}
          onCamera={sayCamera}
        >
          {(pub) => (
            <HostRoom
              pub={pub}
              show={show}
              live={streamStatus === 'LIVE'}
              error={error}
              onRetry={startFailed ? handleTracksReady : undefined}
              onDismissError={() => setError('')}
              bookedId={booked?.id ?? null}
              suite={suite}
              noPicture={noPicture}
            />
          )}
        </BrowserPublisher>
      )}
      <BirthDateSheet step={age} onClose={() => setAge(null)} onDone={afterAge} />
    </div>
  );
}

// ─── Set up ──────────────────────────────────────────────────────

interface SetUpProps {
  noLive: boolean;
  title: string;
  onTitle: (v: string) => void;
  options: ShowOptions;
  onOptions: (v: ShowOptions) => void;
  facing: Facing;
  onFacing: (f: Facing) => void;
  practised: boolean | null;
  followers: number | null;
  username: string;
  name: string;
  creating: boolean;
  error: string;
  onError: (text: string) => void;
  onClose: () => void;
  onSchedule: () => void;
  onGoLive: () => void;
}

/** The camera, straight away. Nothing is made on the server until Go live is tapped. */
function SetUp(p: SetUpProps) {
  const id = useId();
  const v = useVisibleHeight();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<PreviewProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [checks, setChecks] = useState<PreviewChecks>({ camera: false, mic: false, connection: 'checking' });
  const [optionsOpen, setOptionsOpen] = useState(false);
  const { share, note } = useShare(() => shareLink(`${p.name} on Be With Me`, `https://bewithme.live/c/${encodeURIComponent(p.username)}`));
  const blocked = p.noLive || !!problem;
  const typing = v.keyboard;

  function start() {
    if (!p.title.trim()) {
      p.onError('Give your show a title first.');
      titleRef.current?.focus();
      return;
    }
    p.onGoLive();
  }

  const close = (
    <button type="button" onClick={p.onClose} aria-label="Close" className="top-action -ml-2.5 flex-none">
      <X className="h-[26px] w-[26px]" strokeWidth={1.9} />
    </button>
  );
  // Gold goes to the step that fills the room: a booked night, until they have done a real show.
  const scheduleFirst = p.practised === false;

  if (blocked) {
    return (
      <div className="mx-auto flex h-full max-w-[430px] flex-col overflow-y-auto px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)', paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))' }}>
        <div>{close}</div>
        <div className="my-auto py-6">
          {p.noLive ? (
            <>
              <h1 className="t-h1">Going live doesn&apos;t work here</h1>
              <p className="mt-3 text-body text-secondary" role="status">
                This version of the app can&apos;t use the camera or microphone. Use your phone, or open bewithme.live in Safari or Chrome.
              </p>
            </>
          ) : problem === 'denied' ? (
            <>
              <h1 className="t-h1">Your camera is off for this app</h1>
              <ol className="mt-4 space-y-3 text-chat">
                <li>1. Open your phone&apos;s Settings and find Be With Me. In a browser, open the site&apos;s settings from the address bar.</li>
                <li>2. Turn on Camera and Microphone.</li>
                <li>3. Come back here and tap Try again.</li>
              </ol>
            </>
          ) : (
            <>
              <h1 className="t-h1">{problem === 'missing' ? 'No camera found' : "Your camera didn't start"}</h1>
              <p className="mt-3 text-body text-secondary">
                {problem === 'missing' ? 'Connect a camera and a microphone, then try again.' : 'Another app may be using it. Close that app, then try again.'}
              </p>
            </>
          )}
          <p className="mt-5 text-body text-secondary">You can still schedule a show for later.</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {!p.noLive && (
            <button type="button" data-guide="live-start" onClick={() => { setProblem(null); setReady(false); setChecks((c) => ({ ...c, camera: false, mic: false })); setAttempt((n) => n + 1); }} className="q-btn q-btn-quiet q-btn-lg flex-1">Try again</button>
          )}
          <button type="button" onClick={p.onSchedule} className="q-btn q-btn-gold q-btn-lg flex-1">Schedule a show</button>
        </div>
      </div>
    );
  }

  const Tick = ({ ok, label, wait }: { ok: boolean; label: string; wait: string }) => (
    <li className={`flex items-center gap-1.5 text-body ${ok ? 'text-primary' : 'text-tertiary'}`}>
      {ok ? <Check aria-hidden className="h-[18px] w-[18px] text-[rgb(var(--acc-green))]" strokeWidth={2.4} /> : <Minus aria-hidden className="h-[18px] w-[18px]" strokeWidth={2} />}
      {label}<span className="sr-only">{ok ? ', ready' : `, ${wait}`}</span>
    </li>
  );

  return (
    <>
      <Stage
        mode={typing ? 'keyboard' : 'camera'}
        largest="camera"
        focusY={0.4}
        bottomScrim
        media={
          <DevicePreview
            key={attempt}
            facing={p.facing}
            onReady={() => setReady(true)}
            onProblem={(x) => { setReady(false); setProblem(x); }}
            onChecks={(c) => setChecks((was) => ({ ...was, ...c }))}
          />
        }
        top={
          <div className="flex items-center justify-between text-[#fff]">
            {close}
            <p className="text-body font-semibold">Only you can see this</p>
            <button type="button" onClick={() => { setReady(false); setChecks((c) => ({ ...c, camera: false })); p.onFacing(p.facing === 'user' ? 'environment' : 'user'); }} aria-label="Switch camera" className="top-action -mr-2.5 flex-none">
              <SwitchCamera className="h-[26px] w-[26px]" strokeWidth={1.9} />
            </button>
          </div>
        }
        onPicture={
          <div className="text-[#fff]">
            <TitleField
              value={p.title}
              onChange={p.onTitle}
              placeholder="Name your show"
              inputRef={titleRef}
              errorId={p.error ? `${id}-e` : undefined}
              guide={p.title.trim() ? undefined : 'live-title'}
            />
            <div className="mt-1.5 flex items-center justify-between gap-3">
              <span className="text-body">Chat, open to everyone</span>
              <button type="button" onClick={() => setOptionsOpen(true)} className="-my-1.5 -mr-2 flex min-h-[44px] flex-none items-center gap-2 px-2 text-body font-semibold active:opacity-60">
                <SlidersHorizontal aria-hidden className="h-[22px] w-[22px]" strokeWidth={1.9} />Options
              </button>
            </div>
          </div>
        }
        apron={
          <div className="flex min-h-0 flex-1 flex-col justify-between overflow-y-auto pt-3" style={{ paddingBottom: typing ? 10 : 'max(16px, env(safe-area-inset-bottom, 0px))' }}>
            <ul aria-label="Checks" className="flex flex-wrap justify-center gap-x-5 gap-y-1">
              <Tick ok={checks.camera} label="Camera" wait="starting" />
              <Tick ok={checks.mic} label="Mic" wait="say something" />
              <Tick ok={checks.connection === 'ok'} label={checks.connection === 'slow' ? 'Slow connection' : 'Connection'} wait="checking" />
            </ul>
            <div className="flex min-h-[28px] items-center justify-center py-1 text-center">
              {p.error ? (
                <p id={`${id}-e`} role="alert" className="text-body text-live">{p.error}</p>
              ) : checks.camera && !checks.mic && !typing ? (
                <p className="text-body text-secondary">Say something, so we can hear your mic.</p>
              ) : p.followers === 0 ? (
                <button type="button" onClick={share} className="relative text-body text-secondary underline decoration-[var(--text-tertiary)] underline-offset-4 before:absolute before:-inset-3 before:content-['']">
                  {note || 'Send the link to someone before you start.'}
                </button>
              ) : p.followers ? (
                <p className="text-body text-secondary">
                  {p.followers === 1 ? 'Your 1 follower gets told when you start' : `Your ${p.followers.toLocaleString()} followers get told when you start`}
                </p>
              ) : null}
            </div>
            <div className="flex gap-2.5">
              <button type="button" onClick={p.onSchedule} className={`q-btn q-btn-lg flex-1 !px-3 ${scheduleFirst ? 'q-btn-gold' : 'q-btn-quiet'}`}>
                {scheduleFirst ? 'Schedule a show' : 'Schedule instead'}
              </button>
              <button
                type="button"
                data-guide={p.title.trim() ? 'live-go' : undefined}
                onClick={start}
                disabled={!ready && !p.creating}
                aria-busy={p.creating || undefined}
                className={`q-btn q-btn-lg flex-1 !px-3 ${p.practised === true ? 'q-btn-gold' : 'q-btn-quiet'}`}
              >
                {p.creating ? 'Opening' : 'Go live'}
              </button>
            </div>
          </div>
        }
      />
      <ShowOptionsSheet open={optionsOpen} onClose={() => setOptionsOpen(false)} value={p.options} onChange={p.onOptions} />
    </>
  );
}
