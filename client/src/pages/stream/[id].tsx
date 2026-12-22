import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import { MoreHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import { muxStill } from '@/components/home/ClipApron';
import { Stage, type StageMode } from '@/components/stage/Stage';
import { ShowPoster } from '@/components/stage/ShowPoster';
import { LandedGifts } from '@/components/touch';
import { useLandedGifts } from '@/hooks/useLandedGifts';
import { PeopleEdge } from '@/components/room/PeopleEdge';
import { RoomSentence } from '@/components/room/RoomSentence';
import { RoomMoreSheet } from '@/components/room/RoomMoreSheet';
import { GiftMoment, ROOM_FOOT, ROOM_FOOT_KEYBOARD } from '@/components/room/GiftMoment';
import { RoomChat } from '@/components/chat/RoomChat';
import { RoomComposer } from '@/components/chat/RoomComposer';
import { ChatPin } from '@/components/chat/ChatPin';
import { GiftPanel, hasArmedGift } from '@/components/video/GiftPanel';
import { PollOverlay } from '@/components/video/PollOverlay';
import { roomVideo } from '@/components/video/roomVideo';
import type { VideoState } from '@/components/video/VideoSurface';
import { ClubPoolStrip } from '@/components/stream/ClubPoolStrip';
import { GiftGoalBar, type DoubleImpactWindow } from '@/components/stream/GiftGoalBar';
import { EntranceLayer } from '@/components/live-effects/EntranceLayer';
import { MoneyMomentLayer } from '@/components/live-effects/MoneyMomentLayer';
import { SuiteInviteModal } from '@/components/suite/SuiteInviteModal';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { HeartTapOverlay, tapHeart } from '@/components/ui/HeartTapOverlay';
import { useEngagement } from '@/hooks/useEngagement';
import { useFeedEvents } from '@/hooks/useFeedEvents';
import { useReminder } from '@/hooks/useReminder';
import { useRoomPeople } from '@/hooks/useRoomPeople';
import { useViewerPresence } from '@/hooks/useViewerPresence';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { goSignIn } from '@/lib/signIn';
import { goBack } from '@/lib/back';
import { usePool } from '@/lib/pools';
import { fetchShows, firstName, showState, wasLiveLabel, type Show } from '@/lib/shows';
import { useChatStore } from '@/store/chatStore';
import { ApiError, apiFetch } from '@/utils/api';
import { getStoredUser } from '@/utils/authUser';
import { haptic } from '@/utils/native';
import { getSocket, connectSocket } from '@/utils/socket';

const VideoSurface = dynamic(
  () => import('@/components/video/VideoSurface').then((m) => m.VideoSurface),
  { ssr: false, loading: () => <div className="h-full w-full bg-ink-900" /> }
);

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface StreamData {
  id: string;
  title: string;
  description: string | null;
  status: string;
  streamType: string;
  startedAt: string | null;
  endedAt: string | null;
  thumbnailUrl: string | null;
  /** Left out by the server when this viewer may not watch. */
  muxPlaybackId?: string | null;
  replayUrl?: string | null;
  creatorId: string;
  creator: {
    id: string;
    userId: string;
    user: { username: string; displayName: string; avatarUrl?: string | null };
  };
  polls?: Array<{ id: string; question: string; options: any[]; isActive: boolean }>;
}

/** "14 min", "1 h 5 min". Nothing in the first minute. */
function minutes(from: string | null, to: number): string {
  const m = from ? Math.floor((to - new Date(from).getTime()) / 60_000) : 0;
  if (m < 1) return '';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** A screen with nothing on it but one sentence and a way out. */
function Alone({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 bg-ground px-4 text-primary">
      <Head><title>Be With Me</title></Head>
      <div className="mx-auto max-w-[398px]" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
        <button type="button" onClick={onClose} aria-label="Close" className="top-action -mr-2.5 ml-auto"><X aria-hidden className="h-6 w-6" strokeWidth={1.9} /></button>
        <div className="pt-[22vh]">{children}</div>
      </div>
    </div>
  );
}

/** A short hiccup is not worth words. After 4 seconds it is. */
function SlowNote({ text }: { text: string | null }) {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!text) { setShown(null); return; }
    const t = setTimeout(() => setShown(text), 4000);
    return () => clearTimeout(t);
  }, [text]);
  return shown ? <p role="status" className="flex min-h-[44px] items-center text-chat text-secondary">{shown}</p> : null;
}

/** The show is over: the recording if there is one, the next show, Follow. */
function AfterRoom({ stream, own, following, onFollow }: { stream: StreamData; own: boolean; following: boolean | null; onFollow: () => void }) {
  const router = useRouter();
  const first = firstName(stream.creator.user.displayName);
  const [next, setNext] = useState<Show | null>(null);
  useEffect(() => {
    let alive = true;
    fetchShows()
      .then(({ upcoming }) => { if (alive) setNext(upcoming.find((s) => s.creator.creatorId === stream.creatorId && showState(s) !== 'missed') ?? null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [stream.creatorId]);
  const { mine, busy, error, toggle } = useReminder(next?.id);
  const ran = stream.endedAt ? minutes(stream.startedAt, new Date(stream.endedAt).getTime()) : '';
  const canFollow = !own && following === false;

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-5">
      <h1 className="t-h2 text-primary">{own ? 'Your show has ended' : `${first}'s show has ended`}</h1>
      <p className="mt-1 text-body text-secondary">{stream.title}{ran && `, ${ran}`}</p>
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
        {next && <ShowPoster show={next} size="strip" mine={mine} remindBusy={busy} onRemind={toggle} onOpen={() => router.push(`/class/${next.id}`)} />}
        {error && <p role="alert" className="text-label text-live">{error}</p>}
      </div>
      <div className="flex flex-none gap-3 pt-3" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))' }}>
        {stream.replayUrl ? (
          <>
            <button type="button" onClick={() => router.push(`/replay/${stream.id}`)} className="q-btn q-btn-lg q-btn-gold flex-1">Watch the recording</button>
            {canFollow && <button type="button" onClick={onFollow} className="q-btn q-btn-lg q-btn-quiet">Follow</button>}
          </>
        ) : canFollow ? (
          <button type="button" onClick={onFollow} className="q-btn q-btn-lg q-btn-gold flex-1">Follow {first}</button>
        ) : own ? (
          <button type="button" onClick={() => router.push('/dashboard')} className="q-btn q-btn-lg q-btn-gold flex-1">Go to your dashboard</button>
        ) : (
          <button type="button" onClick={() => router.push(`/profile/${stream.creator.user.username}`)} className="q-btn q-btn-lg q-btn-quiet flex-1">See {first}&apos;s page</button>
        )}
      </div>
    </div>
  );
}

/** Where a piece of the page goes when its real home is moved about. */
function Slot({ node }: { node: HTMLElement }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => { at.current?.appendChild(node); }, [node]);
  return <div ref={at} className="flex min-h-0 flex-1 flex-col" />;
}

export default function StreamPage() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : undefined;
  const [stream, setStream] = useState<StreamData | null>(null);
  const [error, setError] = useState<'missing' | 'offline' | null>(null);
  const [retry, setRetry] = useState(0);
  const [me, setMe] = useState<{ id?: string } | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    setSignedIn(!!localStorage.getItem('token'));
    setMe(getStoredUser());
  }, []);

  const creatorId = stream?.creatorId;
  const isLive = stream?.status === 'LIVE';
  const gated = !!stream && stream.streamType !== 'PUBLIC' && !('muxPlaybackId' in stream);
  const own = !!stream && !!me?.id && me.id === stream.creator.userId;
  /** In the room: it is live and this person may see it. */
  const watching = isLive && !gated;

  // ── The show ──
  useEffect(() => {
    if (!id) return;
    setStream(null);
    setError(null);
  }, [id]);
  const joinedTrackedRef = useRef(false); // one stream_join per visit, though we read again and again
  const { trackEvent, trackViewDuration } = useFeedEvents();
  const ended = !!stream && !isLive;
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const read = () =>
      apiFetch<{ stream: StreamData }>(`/api/streams/${id}`)
        .then(({ stream: s }) => {
          if (!alive) return;
          setStream(s);
          setError(null);
          if (s?.creator && !joinedTrackedRef.current) {
            joinedTrackedRef.current = true;
            trackEvent(s.creatorId || s.creator.id || '', 'stream_join', undefined, s.id);
          }
        })
        .catch((err) => {
          if (!alive) return;
          // Not found also means blocked: the same words for both. One missed
          // read in the middle of a show is nothing; the next one comes soon.
          if (err instanceof ApiError && (err.statusCode === 404 || err.statusCode === 400)) setError('missing');
          else setError('offline');
        });
    read();
    // Live: notice the end quickly. Ended: the recording takes a few minutes.
    const timer = setInterval(() => { if (!document.hidden) read(); }, ended ? 20_000 : 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [id, retry, ended, trackEvent]);

  // A booked show has nothing to watch yet. Its own page takes over and sends
  // people back here the moment it starts.
  useEffect(() => {
    if (stream?.status === 'SCHEDULED') router.replace(`/class/${stream.id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream?.status, stream?.id]);

  useEffect(() => {
    if (!creatorId || !id) return;
    return trackViewDuration(creatorId, id);
  }, [creatorId, id, trackViewDuration]);

  // ── The people ──
  useViewerPresence(watching ? id : undefined);
  const { trackEvent: trackEngagement } = useEngagement(id);
  // Ask who is here a moment after we came in, so the first answer has us in it.
  const [peopleReady, setPeopleReady] = useState(false);
  useEffect(() => {
    setPeopleReady(false);
    if (!watching) return;
    const t = setTimeout(() => setPeopleReady(true), 700);
    return () => clearTimeout(t);
  }, [watching, id]);
  const room = useRoomPeople(peopleReady ? id : null, stream?.creator.userId);

  // "You came in" only once the server lists us: a hidden account is not seen,
  // so it is not told that it was.
  const listed = room.people.some((p) => p.isMe);
  const saidHello = useRef(false);
  const helloTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(helloTimer.current), []);
  const addMessage = useChatStore((s) => s.addMessage);
  const hostFirst = stream ? firstName(stream.creator.user.displayName) : '';
  useEffect(() => {
    if (!listed || saidHello.current || own) return;
    saidHello.current = true;
    // Said once, then the line is given back to the conversation.
    helloTimer.current = setTimeout(() => useChatStore.getState().removeMessage(`hello-${id}`), 6000);
    addMessage({
      id: `hello-${id}`, type: 'system', username: 'system', displayName: '', role: 'SYSTEM',
      content: `You came in. ${hostFirst} can see you're here.`, timestamp: new Date().toISOString(),
    });
  }, [listed, own, id, hostFirst, addMessage]);

  // ── What this person already has here ──
  const [following, setFollowing] = useState<boolean | null>(null);
  const [membership, setMembership] = useState<string | null>(null);
  useEffect(() => {
    if (!creatorId) return;
    if (!localStorage.getItem('token')) { setFollowing(false); return; }
    let alive = true;
    apiFetch<{ following: string[] }>('/api/feed/following')
      .then((d) => { if (alive) setFollowing(!!d?.following?.includes(creatorId)); })
      .catch(() => {});
    apiFetch<any>(`/api/fan-subscriptions/check/${creatorId}`)
      .then((d) => { if (alive) setMembership(d?.subscription?.tier?.name ?? null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [creatorId]);

  // The creator's Double Impact hour opens and closes on the hour.
  const [doubleImpact, setDoubleImpact] = useState<DoubleImpactWindow | null>(null);
  useEffect(() => {
    if (!creatorId || !watching) return;
    let alive = true;
    const load = () => {
      fetch(`${API_URL}/api/plus/double-impact?creatorId=${creatorId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (alive && d) setDoubleImpact(d); })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [creatorId, watching]);

  const [haloRings, setHaloRings] = useState<Record<string, number>>({});
  // A Halo buys its sender 60 seconds of a gold ring in the chat.
  useEffect(() => {
    if (!id || !watching) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;
    const socket = getSocket() ?? connectSocket(token);
    const onGift = (data: any) => {
      if (data?.giftType !== 'halo') return;
      if (data.streamId && data.streamId !== id) return;
      const uname = data.senderUsername;
      if (!uname) return;
      setHaloRings((prev) => ({ ...prev, [uname]: Date.now() + 60_000 }));
      // Drop the entry when it lapses so the object can't grow all night.
      setTimeout(() => {
        setHaloRings((prev) => {
          if (!prev[uname] || prev[uname] > Date.now()) return prev;
          const next = { ...prev };
          delete next[uname];
          return next;
        });
      }, 61_000);
    };
    socket.on('gift-received', onGift);
    return () => { socket.off('gift-received', onGift); };
  }, [id, watching]);

  const [suiteInvite, setSuiteInvite] = useState<{ expiresAt: string } | null>(null);
  const [showSuiteInvite, setShowSuiteInvite] = useState(false);
  const [suiteError, setSuiteError] = useState('');
  const seenInviteIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!suiteError) return;
    const t = setTimeout(() => setSuiteError(''), 4000);
    return () => clearTimeout(t);
  }, [suiteError]);
  // Check for Suite invite — track seen IDs to prevent re-showing
  useEffect(() => {
    if (!id || !watching) return;
    const token = localStorage.getItem('token');
    if (!token) return;

    const checkInvite = () => {
      fetch(`${API_URL}/api/streams/${id}/suite/my-invite`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (data?.invited && data.invite?.status === 'PENDING') {
            const inviteId = data.invite.id;
            if (!seenInviteIds.current.has(inviteId)) {
              seenInviteIds.current.add(inviteId);
              setSuiteInvite({ expiresAt: data.invite.expiresAt });
              setShowSuiteInvite(true);
            }
          }
        })
        .catch(() => {});
    };

    checkInvite();
    const interval = setInterval(checkInvite, 10000);
    return () => clearInterval(interval);
  }, [id, watching]);

  function handleFollow() {
    const t = localStorage.getItem('token');
    // Logged-out viewers used to hit a silent no-op here — the #1 "follow
    // button doesn't work" report. Send them to login like every other surface.
    if (!t) { goSignIn(); return; }
    if (!stream) return;
    if (!creatorId) return;
    // Optimistic UI
    setFollowing((prev) => !prev);
    fetch(`${API_URL}/api/feed/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
      body: JSON.stringify({ creatorId }),
    })
      .then((r) => {
        // fetch resolves on 4xx/5xx — treat those as failures too, or the
        // button shows "Following" while nothing was saved.
        if (!r.ok) throw new Error(`follow ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data) setFollowing(data.followed);
      })
      .catch(() => setFollowing((prev) => !prev)); // revert on error
  }

  // ── Hearts are free. Money is only ever spent from the gift view. ──
  const hearts = useRef<{ tap: () => void; tapBurst: (n?: number) => void } | null>(null);
  const liked = useRef(false);
  function handleLike() {
    if (!stream) return;
    hearts.current?.tap(); // at once, however fast they tap
    haptic('light');
    tapHeart(stream.id);
    if (liked.current) return;
    liked.current = true;
    trackEvent(stream.creatorId || '', 'like', undefined, stream.id);
    trackEngagement('like');
  }

  // ── Picture and sound ──
  const [video, setVideo] = useState<VideoState>('loading');
  const [sound, setSound] = useState(false);
  const [soundTried, setSoundTried] = useState(false);
  const onVideoState = useCallback((s: VideoState) => {
    setVideo(s);
    if (s === 'loading') setSound(false);
  }, []);
  // Must run inside the tap: phones only allow sound from a real touch.
  const toggleSound = () => {
    const v = roomVideo();
    if (!v) return;
    setSoundTried(true);
    if (sound && video !== 'blocked') { v.muted = true; setSound(false); return; }
    v.muted = false;
    v.volume = 1;
    v.play()?.catch(() => {});
    setSound(true);
  };

  // ── What is open ──
  const [gifts, setGifts] = useState(false);
  const [more, setMore] = useState(false);
  const [showChat, setShowChat] = useState(true);
  // Back from a purchase with a gift still queued: show it going out.
  useEffect(() => { if (id && hasArmedGift(id)) setGifts(true); }, [id]);
  const openGifts = () => {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    setGifts(true);
  };
  useEffect(() => {
    if (!gifts) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setGifts(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [gifts]);

  // One slim line above the chat at a time: arrival, poll, pool, goal.
  const [arrival, setArrival] = useState(false);
  const [bigGift, setBigGift] = useState(false);
  const landed = useLandedGifts(id, watching);
  const picture = useRef<HTMLDivElement>(null);
  const pools = usePool(watching ? id : undefined);
  const poll = stream?.polls?.[0];
  const poolOn = !!(pools.pool || pools.fired || pools.refunded);

  const { keyboard } = useVisibleHeight();
  const mode: StageMode = gifts ? 'gifts' : keyboard && !more ? 'keyboard' : 'room';

  // The chat holds the connection, so it must outlive the switch to gifts and
  // back. It lives in a box of its own that moves into the strip when shown.
  const [chatBox, setChatBox] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = document.createElement('div');
    el.className = 'flex min-h-0 flex-1 flex-col';
    setChatBox(el);
  }, []);

  const leave = () => goBack('/?tab=live');
  const toProfile = () => { if (stream?.creator.user.username) router.push(`/profile/${stream.creator.user.username}`); };

  if (error === 'missing' || (error === 'offline' && !stream)) {
    return (
      <Alone onClose={leave}>
        {error === 'missing' ? (
          <EmptyLine title="This show isn't here" detail="It may have been taken down, or the link is wrong." action={{ label: 'Go to Home', onClick: () => router.push('/?tab=live'), gold: true }} />
        ) : (
          <EmptyLine title="Can't reach Be With Me" detail="Check your connection and try again." action={{ label: 'Try again', onClick: () => { setError(null); setRetry((n) => n + 1); }, gold: true }} />
        )}
      </Alone>
    );
  }

  const user = stream?.creator.user;
  const name = user?.displayName || '';
  const liveFor = isLive ? minutes(stream!.startedAt, Date.now()) : '';
  const crowd = room.total >= 10;
  const edge = watching && !keyboard && !gifts && (room.people.length > 0 || crowd);

  const top = (
    <>
      <div className="flex items-center gap-2.5 text-[#fff]">
        {stream && (
          <>
            <button type="button" onClick={() => setMore(true)} aria-label={`About ${name}'s show`} className="flex min-h-[44px] min-w-0 items-center gap-2.5 text-left active:opacity-60">
              <Face name={name} src={user!.avatarUrl} size={36} />
              <span className="min-w-0">
                <span className="t-name block truncate">{name}</span>
                <span className="flex items-center gap-1.5 text-label">
                  {isLive && <span aria-hidden className="h-2 w-2 flex-none rounded-full bg-live-dot" />}
                  {isLive ? `Live${liveFor ? `, ${liveFor}` : ''}` : stream.endedAt ? wasLiveLabel(stream.endedAt) : 'Show ended'}
                </span>
              </span>
            </button>
            {isLive && following === false && !own && (
              <button type="button" onClick={handleFollow} className="q-btn q-btn-sm q-btn-video ml-auto flex-none">Follow</button>
            )}
            <button type="button" onClick={() => setMore(true)} aria-label="More" className={`top-action flex-none !text-[#fff] ${isLive && following === false && !own ? '-ml-1.5' : 'ml-auto'}`}>
              <MoreHorizontal aria-hidden className="h-6 w-6" strokeWidth={1.9} />
            </button>
          </>
        )}
        <button type="button" onClick={leave} aria-label="Close" className={`top-action -mr-2.5 flex-none !text-[#fff] ${stream ? '-ml-2.5' : 'ml-auto'}`}>
          <X aria-hidden className="h-6 w-6" strokeWidth={1.9} />
        </button>
      </div>
      {watching && id && (
        <GiftMoment
          streamId={id}
          compact={mode === 'keyboard'}
          onActive={setBigGift}
          originFor={(u) => {
            const i = crowd ? -1 : room.people.findIndex((p) => p.username === u);
            return i < 0 ? 42 : 42 + i * 64;
          }}
        />
      )}
    </>
  );

  const moreSheet = stream && (
    <RoomMoreSheet
      open={more}
      onClose={() => setMore(false)}
      streamId={stream.id}
      creatorId={creatorId}
      creatorUsername={user!.username}
      creatorName={name}
      title={stream.title}
      description={stream.description}
      signedIn={signedIn}
      own={own}
      membership={membership}
      chatShown={showChat}
      onToggleChat={watching ? () => setShowChat((v) => !v) : undefined}
      onProfile={toProfile}
      onSignIn={() => goSignIn()}
      onBlocked={() => router.push('/')}
    />
  );

  if (stream && (gated || (ended && stream.status !== 'SCHEDULED'))) {
    const recording = /stream\.mux\.com\/([^./?]+)/.exec(stream.replayUrl ?? '')?.[1];
    const still = stream.thumbnailUrl || muxStill(recording);
    return (
      <>
        <Head><title>{`${stream.title || name} - Be With Me`}</title></Head>
        <Stage
          mode="room"
          media={still
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={still} alt="" draggable={false} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
            : <div className="h-full w-full bg-ink-900" />}
          top={top}
          apron={gated ? (
            <div className="flex flex-1 flex-col pt-5">
              <h1 className="t-h2 text-primary">This show is for {hostFirst}&apos;s members</h1>
              <p className="mt-1.5 text-body text-secondary">{signedIn ? stream.title : 'Already a member? Sign in to watch.'}</p>
              <button type="button" onClick={signedIn ? toProfile : () => goSignIn()} className="q-btn q-btn-lg q-btn-gold mt-auto w-full" style={{ marginBottom: 'max(16px, env(safe-area-inset-bottom, 0px))' }}>
                {signedIn ? 'See memberships' : 'Sign in'}
              </button>
            </div>
          ) : (
            <AfterRoom stream={stream} own={own} following={following} onFollow={handleFollow} />
          )}
        />
        {moreSheet}
      </>
    );
  }

  const soundWords = video === 'blocked' ? 'Tap to play' : soundTried || mode !== 'room' ? '' : 'Tap for sound';
  const soundButton = watching && stream!.muxPlaybackId && video !== 'failed' && !bigGift && (
    <button
      type="button"
      onClick={toggleSound}
      aria-label={video === 'blocked' ? 'Play' : sound ? 'Turn sound off' : 'Turn sound on'}
      className={`q-btn q-btn-video ${soundWords ? '!px-4' : 'q-btn-icon'}`}
    >
      {sound && video !== 'blocked' ? <Volume2 aria-hidden className="h-6 w-6" strokeWidth={1.9} /> : <VolumeX aria-hidden className="h-6 w-6" strokeWidth={1.9} />}
      {soundWords}
    </button>
  );

  // Said once, in the strip, never over the picture.
  const note = error === 'offline' || video === 'stalled' ? 'Reconnecting'
    : video === 'failed' ? "This video can't play right now"
    : watching && !stream!.muxPlaybackId ? `Waiting for ${hostFirst}'s picture` : null;

  const chat = watching && id && stream && chatBox && createPortal(
    <>
      <div className={mode === 'keyboard' ? 'hidden' : edge && !crowd ? 'pt-[34px]' : crowd ? 'pt-3' : 'pt-5'}>
        {!crowd && (room.ready
          ? <RoomSentence room={room} hostName={name} as={own ? 'host' : signedIn ? 'viewer' : 'visitor'} />
          : <p className="t-h2 invisible" aria-hidden>.</p>)}
        <SlowNote text={note} />
        <div className={note ? 'hidden' : ''}>
          <EntranceLayer streamId={id} line onActive={setArrival} />
          <div className={arrival ? 'hidden' : ''}>
            {poll && <PollOverlay poll={poll} streamId={id} />}
            <div className={poll ? 'hidden' : ''}>
              <ClubPoolStrip streamId={id} creatorName={name} onChip={openGifts} />
              <div className={poolOn ? 'hidden' : ''}><GiftGoalBar streamId={id} doubleImpact={doubleImpact} /></div>
            </div>
          </div>
        </div>
      </div>
      <div className={showChat ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <div className="pt-1 empty:hidden"><ChatPin streamId={id} /></div>
        {!signedIn && <p className="pt-3 text-body text-tertiary">Sign in to see what people are saying</p>}
        <RoomChat streamId={id} hostUsername={user!.username} haloRings={haloRings} className="flex-1" />
      </div>
      {!showChat && <div className="flex-1" />}
      <div className="flex-none pt-3" style={{ minHeight: mode === 'keyboard' ? ROOM_FOOT_KEYBOARD : ROOM_FOOT }}>
        <RoomComposer streamId={id} hostName={name} onHeart={handleLike} onGift={own ? undefined : openGifts} isHost={own} />
      </div>
    </>,
    chatBox,
  );

  return (
    <>
      <Head><title>{stream ? `${stream.title || name} - Be With Me` : 'Be With Me'}</title></Head>
      <Stage
        mode={mode}
        largest="room"
        focusY={0.35}
        media={
          <VideoSurface
            playbackId={watching ? stream!.muxPlaybackId ?? null : null}
            streamId={id}
            streamStatus={stream?.status || ''}
            creatorName={name}
            title={stream?.title || ''}
            viewerUserId={me?.id}
            isLive={isLive}
            onState={onVideoState}
          />
        }
        // Stage's own words would land on the people's names; the strip says it instead.
        state={video === 'loading' || video === 'failed' ? 'loading' : 'playing'}
        still={stream?.thumbnailUrl}
        top={top}
        onPicture={!edge && soundButton ? <div className="flex justify-end">{soundButton}</div> : undefined}
        pictureRef={picture}
        // Only touchable in the plain room: the gift tray needs the picture's edge for throwing.
        onFloor={watching && landed.length > 0 && (
          <LandedGifts items={landed} displayOnly={own || mode !== 'room'} floorInset={edge ? 45 : 0} paused={bigGift || mode === 'keyboard'} />
        )}
        edge={edge && (
          <div className="relative">
            <PeopleEdge people={room.people} total={room.total} />
            {/* Beside a few faces, above many. */}
            <div className={`absolute right-4 ${room.people.length > (soundWords ? 3 : 4) || crowd ? '-top-14' : '-top-[15px]'}`}>{soundButton}</div>
          </div>
        )}
        apron={gifts && id ? (
          <GiftPanel inline stageRef={picture} canThrow={watching && !own} streamId={id} onClose={() => setGifts(false)} creatorName={name} streamTitle={stream?.title} doubleImpact={doubleImpact} />
        ) : chatBox && <Slot node={chatBox} />}
      />
      {chat}

      {watching && id && (
        <div className="pointer-events-none fixed inset-y-0 left-1/2 z-20 w-full max-w-[430px] -translate-x-1/2 overflow-hidden">
          <HeartTapOverlay streamId={id} controlRef={hearts} />
          {own && <MoneyMomentLayer streamId={id} hold={bigGift} />}
        </div>
      )}
      {moreSheet}

      {suiteError && (
        <p role="alert" className="fixed inset-x-4 z-50 mx-auto max-w-[398px] rounded-2xl bg-ink-900 px-4 py-3 text-body text-primary" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 60px)' }}>{suiteError}</p>
      )}
      {suiteInvite && stream && (
        <SuiteInviteModal
          streamId={stream.id}
          isOpen={showSuiteInvite}
          expiresAt={suiteInvite.expiresAt}
          onAccept={async () => {
            // SuiteInviteModal already called /respond — just get token and navigate
            setShowSuiteInvite(false);
            try {
              const token = localStorage.getItem('token');
              const res = await fetch(`${API_URL}/api/streams/${stream.id}/suite/join-token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              });
              const data = await res.json();
              if (!res.ok) {
                setSuiteError(data.error?.message || "You couldn't be added. Try again.");
                return;
              }
              if (data.token && data.wsUrl) {
                const params = new URLSearchParams({
                  token: data.token,
                  wsUrl: data.wsUrl,
                  room: data.room,
                  role: data.role,
                });
                router.push(`/suite/${stream.id}?${params.toString()}`);
              } else {
                setSuiteError("You couldn't be added. Try again.");
              }
            } catch (err: any) {
              setSuiteError(err.message || "You couldn't be added. Try again.");
            }
          }}
          onDecline={() => {
            // SuiteInviteModal already called /respond with accept:false
            setShowSuiteInvite(false);
            setSuiteInvite(null);
          }}
        />
      )}
    </>
  );
}
