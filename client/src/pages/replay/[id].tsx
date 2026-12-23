/**
 * /replay/[id]: one show, after the fact.
 *
 * The picture fills the stage with the player's own controls. Beneath it: whose
 * show it was, when, and a way to thank them. The gift button opens the
 * off-stage sheet with surface 'replay', so a gift sent here lands on the gift
 * wall below it, exactly as it would on the profile.
 *
 * Contract: GET /api/streams/:id/replay -> { replayUrl, stream, creator, giftWall }.
 *   403 PLUS_REQUIRED -> the paywall, sourced 'replay'
 *   404               -> "This recording isn't here"
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { authHeaders } from '@/utils/api';
import { saveHeart } from '@/lib/myHearts';
import { goSignIn } from '@/lib/signIn';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import GiftWall from '@/components/gift/GiftWall';
import { ClipApron, ClipMoreSheet, Note, shareLink } from '@/components/home/ClipApron';
import { Stage } from '@/components/stage/Stage';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { Row } from '@/components/ui/Row';
import { recordingStill } from '@/lib/recordingStill';
import { firstName, wasLiveLabel } from '@/lib/shows';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { giftWords } from '@/lib/liveEffects/catalog';
import { trackPlusPromptShown } from '@/lib/analytics';
import { personHue } from '@/lib/hue';
import { getStoredUser } from '@/utils/authUser';

const MuxPlayer = dynamic(() => import('@mux/mux-player-react'), { ssr: false });

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface ReplayPayload {
  replayUrl: string | null;
  muxPlaybackId: string | null;
  title: string;
  endedAt: string | null;
  creatorId: string | null;
  creatorUserId: string | null;
  creatorName: string;
  creatorUsername: string | null;
  creatorAvatarUrl: string | null;
  likes: number;
  liked: boolean;
}

/** A Mux HLS url carries its own playback id — prefer the real player. */
function playbackIdFrom(url: string | null, explicit: string | null): string | null {
  if (explicit) return explicit;
  if (!url) return null;
  const m = /stream\.mux\.com\/([A-Za-z0-9]+)(?:\.m3u8|\/)/.exec(url);
  return m ? m[1] : null;
}

function normalize(body: unknown): ReplayPayload | null {
  const b = body as Record<string, any> | null;
  if (!b) return null;
  const stream = (b.stream ?? {}) as Record<string, any>;
  const creator = (b.creator ?? stream.creator ?? {}) as Record<string, any>;
  const user = (creator.user ?? creator) as Record<string, any>;
  const replayUrl: string | null = b.replayUrl ?? stream.replayUrl ?? null;
  if (!replayUrl && !stream.muxPlaybackId) return null;
  return {
    replayUrl,
    muxPlaybackId: stream.muxPlaybackId ?? b.muxPlaybackId ?? null,
    title: String(stream.title || b.title || 'Live show'),
    endedAt: stream.endedAt ?? b.endedAt ?? null,
    creatorId: creator.creatorId ?? creator.id ?? stream.creatorId ?? null,
    creatorUserId: user.id ?? creator.userId ?? null,
    creatorName: String(user.displayName || user.username || 'This creator'),
    creatorUsername: user.username ?? null,
    creatorAvatarUrl: user.avatarUrl ?? null,
    likes: stream.likes ?? 0,
    liked: !!stream.liked,
  };
}

export default function ReplayPage() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const { plus, plusPurchasable } = usePlus();

  const [data, setData] = useState<ReplayPayload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'locked' | 'missing' | 'failed'>('loading');
  const [tries, setTries] = useState(0);
  const [sheet, setSheet] = useState<'gift' | 'more' | 'report' | null>(null);
  const [wall, setWall] = useState(false);
  const [wallKey, setWallKey] = useState(0);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!router.isReady || !id) return;
    let alive = true;
    setState('loading');
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    fetch(`${API_URL}/api/streams/${encodeURIComponent(id)}/replay`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 403) { setState('locked'); return; }
        if (!res.ok) { setState(res.status >= 500 ? 'failed' : 'missing'); return; }
        const payload = normalize(await res.json().catch(() => null));
        if (!payload) { setState('missing'); return; }
        setData(payload);
        setState('ready');
      })
      .catch(() => { if (alive) setState('failed'); });
    return () => { alive = false; };
  }, [router.isReady, id, tries]);

  useEffect(() => {
    if (state === 'locked') trackPlusPromptShown('replay', { surface: 'replay_player' });
  }, [state]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // `GET /api/streams/:id/replay` identifies the creator by CreatorProfile id
  // and username, not by User id — and the off-stage sheet needs the User id
  // for the follow-up note. One public profile read fills it in.
  const [creatorUserId, setCreatorUserId] = useState<string | null>(null);
  useEffect(() => {
    if (!data?.creatorUsername || data.creatorUserId) return;
    let alive = true;
    fetch(`${API_URL}/api/users/profile/${encodeURIComponent(data.creatorUsername)}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d?.user?.id) setCreatorUserId(d.user.id); })
      .catch(() => {});
    return () => { alive = false; };
  }, [data?.creatorUsername, data?.creatorUserId]);

  const likedNow = useRef(false); likedNow.current = !!data?.liked;
  async function like() {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    const put = (liked: boolean) => setData((d) => d && d.liked !== liked ? { ...d, liked, likes: Math.max(0, d.likes + (liked ? 1 : -1)) } : d);
    const want = !data?.liked;
    put(want);
    const saved = await saveHeart('streams', String(id), want);
    if (saved === likedNow.current) return;
    put(saved);
    setToast("Like didn't save. Try again.");
  }

  const playbackId = useMemo(
    () => playbackIdFrom(data?.replayUrl ?? null, data?.muxPlaybackId ?? null),
    [data?.replayUrl, data?.muxPlaybackId],
  );
  const creatorUser = data?.creatorUserId || creatorUserId;
  const own = !!creatorUser && getStoredUser()?.id === creatorUser;
  const giftable = !!(data?.creatorId && creatorUser) && !own;
  const label = data?.endedAt ? wasLiveLabel(data.endedAt) : 'Recording';
  const still = recordingStill(playbackId);
  const back = () => goBack(data?.creatorUsername ? `/profile/${data.creatorUsername}` : '/');
  // A poster that is not there yet would draw a broken picture.
  const [poster, setPoster] = useState<string | undefined>();
  useEffect(() => {
    setPoster(undefined);
    if (!still) return;
    const img = new Image();
    img.onload = () => setPoster(still);
    img.src = still;
    return () => { img.onload = null; };
  }, [still]);

  if (!data || state !== 'ready') {
    return (
      <>
        <Head><title>Recording · Be With Me</title></Head>
        <main className="under-notch mx-auto min-h-[100dvh] max-w-[430px] bg-ground px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
          <button type="button" onClick={back} aria-label="Back" className="top-action -ml-2.5">
            <ChevronLeft aria-hidden className="h-[26px] w-[26px]" strokeWidth={1.9} />
          </button>
          {state === 'locked' && (
            <EmptyLine
              title="Shows older than 14 days are part of Plus"
              detail="Newer ones are free for everyone. With Plus, this one plays right now."
              action={plusPurchasable && !plus ? { label: 'Join Plus', gold: true, onClick: () => openPlusPaywall('replay') } : undefined}
            />
          )}
          {state === 'missing' && <EmptyLine title="This recording isn't here" detail="It may have been taken down." action={{ label: 'Go back', onClick: back }} />}
          {state === 'failed' && <EmptyLine title="The recording didn't load." action={{ label: 'Try again', onClick: () => setTries((n) => n + 1) }} />}
        </main>
      </>
    );
  }

  return (
    <>
      <Head><title>{`${data.title} · ${label} · Be With Me`}</title></Head>
      <Stage
        mode={wall ? 'gifts' : 'watch'}
        largest="watch"
        hue={personHue(data.creatorUsername)}
        focusY={0.35}
        top={
          <div className="-mx-2.5 flex items-center text-[#fff]">
            <button type="button" onClick={back} aria-label="Back" className="top-action flex-none !text-[#fff]">
              <ChevronLeft aria-hidden className="h-[26px] w-[26px]" strokeWidth={1.9} />
            </button>
            <p className="t-name">{label}</p>
          </div>
        }
        media={playbackId ? (
          <MuxPlayer
            playbackId={playbackId}
            streamType="on-demand"
            playsInline
            autoPlay={false}
            poster={poster}
            style={{ width: '100%', height: '100%', '--media-object-fit': 'cover', '--media-background-color': 'transparent' } as any}
            primaryColor="#F7F5FA"
            accentColor="#F5C044"
          />
        ) : (
          <video src={data.replayUrl || undefined} controls playsInline preload="metadata" />
        )}
        apron={wall ? (
          <>
            <div className="-mr-3 flex flex-none items-center justify-between pt-2.5">
              <h2 className="t-h2">Gifts for {firstName(data.creatorName)}</h2>
              <button type="button" onClick={() => setWall(false)} aria-label="Close gifts" className="top-action"><X aria-hidden className="h-6 w-6" strokeWidth={1.9} /></button>
            </div>
            <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto pb-3">
              {data.creatorUsername && <GiftWall username={data.creatorUsername} creatorName={data.creatorName} refreshKey={wallKey} />}
            </div>
            {giftable && (
              <button type="button" onClick={() => setSheet('gift')} className="q-btn q-btn-lg q-btn-gold w-full flex-none" style={{ marginBottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}>
                Send {firstName(data.creatorName)} a gift
              </button>
            )}
          </>
        ) : (
          <>
            <ClipApron
              name={data.title}
              username={data.creatorUsername || ''}
              face={data.creatorName}
              avatarUrl={data.creatorAvatarUrl}
              line={data.creatorName}
              action={giftable ? <button type="button" onClick={() => setSheet('gift')} className="q-btn q-btn-gold mr-1 flex-none !px-4">Gift</button> : undefined}
              liked={data.liked}
              likes={data.likes}
              onLike={like}
              onShare={async () => { if (await shareLink(`${data.creatorName}: ${data.title}`, `https://bewithme.live/replay/${id}`)) setToast('Link copied'); }}
              onMore={() => setSheet('more')}
            />
            {/* On a short phone the picture takes this line; the wall is in More too. */}
            <button type="button" onClick={() => setWall(true)} className="hidden min-h-[52px] items-center border-t border-hairline text-left text-body text-secondary active:opacity-60 [@media(min-height:760px)]:flex">
              Gifts {firstName(data.creatorName)} got this week
              <ChevronRight aria-hidden className="ml-auto h-5 w-5 text-tertiary" strokeWidth={1.9} />
            </button>
          </>
        )}
      />

      <ClipMoreSheet
        open={sheet === 'more'}
        onClose={() => setSheet(null)}
        name={data.creatorName}
        username={data.creatorUsername || ''}
        title={data.title}
        caption={label}
        onReport={() => setSheet('report')}
      >
        <Row title={`Gifts ${firstName(data.creatorName)} got this week`} onClick={() => { setSheet(null); setWall(true); }} />
      </ClipMoreSheet>
      <ReportSheet
        open={sheet === 'report'}
        onClose={() => setSheet(null)}
        targetCreatorId={data.creatorId || undefined}
        targetStreamId={id}
        targetName={data.creatorUsername || undefined}
        onBlocked={() => router.replace('/')}
      />
      {giftable && (
        <OffStageGiftSheet
          open={sheet === 'gift'}
          onClose={() => setSheet(null)}
          creatorId={data.creatorId as string}
          creatorUserId={creatorUser as string}
          creatorName={data.creatorName} creatorUsername={data.creatorUsername}
          creatorAvatarUrl={data.creatorAvatarUrl}
          surface="replay"
          onSent={({ giftType }) => {
            setWallKey((k) => k + 1);
            setToast(`You sent ${giftWords(giftType, 1)}`);
          }}
        />
      )}
      <Note>{toast || null}</Note>
    </>
  );
}
