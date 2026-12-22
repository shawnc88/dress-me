/**
 * /replay/[id] — one show, after the fact.
 *
 * The replay keeps the room's two jobs: watch, and pay the person you're
 * watching. The player is the same Mux player the reels use (dynamic, ssr
 * false, with a plain <video> fallback for a direct file), and the Gift button
 * opens the off-stage sheet with surface 'replay' — so a gift sent here lands
 * on the gift wall right below it, exactly as it would on the profile.
 *
 * Contract: GET /api/streams/:id/replay → { replayUrl, stream, creator, giftWall }.
 *   403 PLUS_REQUIRED → the paywall, sourced 'replay'
 *   404              → "that replay isn't here", never an error shelf
 */
import { useEffect, useMemo, useState } from 'react';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, Gift, Lock } from 'lucide-react';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import GiftWall from '@/components/gift/GiftWall';
import { Portrait } from '@/components/gift/primitives';
import { ReplayGlyph } from '@/components/plus/PlusGlyphs';
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { getGift } from '@/lib/liveEffects/catalog';
import { trackPlusPromptShown } from '@/lib/analytics';
import { endedLabel } from '@/lib/replays';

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
  };
}

export default function ReplayPage() {
  const router = useRouter();
  const reduce = useReducedMotion();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const { plus, plusPurchasable } = usePlus();

  const [data, setData] = useState<ReplayPayload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'locked' | 'missing'>('loading');
  const [showGift, setShowGift] = useState(false);
  const [wallKey, setWallKey] = useState(0);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!router.isReady || !id) return;
    let alive = true;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    fetch(`${API_URL}/api/streams/${encodeURIComponent(id)}/replay`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 403) { setState('locked'); return; }
        if (!res.ok) { setState('missing'); return; }
        const payload = normalize(await res.json().catch(() => null));
        if (!payload) { setState('missing'); return; }
        setData(payload);
        setState('ready');
      })
      .catch(() => { if (alive) setState('missing'); });
    return () => { alive = false; };
  }, [router.isReady, id]);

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
    fetch(`${API_URL}/api/users/profile/${encodeURIComponent(data.creatorUsername)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d?.user?.id) setCreatorUserId(d.user.id); })
      .catch(() => {});
    return () => { alive = false; };
  }, [data?.creatorUsername, data?.creatorUserId]);

  const playbackId = useMemo(
    () => playbackIdFrom(data?.replayUrl ?? null, data?.muxPlaybackId ?? null),
    [data?.replayUrl, data?.muxPlaybackId],
  );
  const creatorUser = data?.creatorUserId || creatorUserId;
  const giftable = !!(data?.creatorId && creatorUser);

  return (
    <>
      <Head><title>{data ? `${data.title} · replay` : 'Replay'} · Be With Me</title></Head>

      <div className="min-h-screen bg-base surface-cinema pb-28">
        {/* Back — over the player, where a full-bleed video expects it */}
        <div
          className="absolute left-0 right-0 z-30 px-4"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}
        >
          <button
            onClick={() => goBack(data?.creatorUsername ? `/profile/${data.creatorUsername}` : '/')}
            aria-label="Back"
            className="flex h-11 w-11 min-h-[44px] items-center justify-center rounded-full border border-white/10 bg-ink-950/60 text-white backdrop-blur-xl"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        </div>

        {/* ─── The player ─── */}
        <div className="relative aspect-[9/16] max-h-[76vh] w-full overflow-hidden bg-black">
          {state === 'ready' && playbackId ? (
            <MuxPlayer
              playbackId={playbackId}
              streamType="on-demand"
              playsInline
              autoPlay={false}
              style={{ width: '100%', height: '100%', objectFit: 'contain' } as any}
              primaryColor="#F5C044"
            />
          ) : state === 'ready' && data?.replayUrl ? (
            <video
              src={data.replayUrl}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full object-contain"
            />
          ) : (
            <div
              className="flex h-full w-full flex-col items-center justify-center px-8 text-center"
              style={{
                background:
                  'radial-gradient(70% 50% at 50% 0%,rgba(245,192,68,0.16),transparent 60%),linear-gradient(180deg,#1E1935,#07060E)',
              }}
            >
              {state === 'loading' ? (
                <span className="h-6 w-6 animate-spin rounded-full border-2 border-gold-400 border-t-transparent" aria-label="Loading" />
              ) : state === 'locked' ? (
                <>
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gold-400/15 text-gold-300">
                    <Lock className="h-5 w-5" aria-hidden />
                  </span>
                  <p className="mt-3 text-[15px] font-bold text-white">
                    Replays older than 14 days are part of Plus
                  </p>
                  <p className="mt-1 max-w-[32ch] text-[12px] leading-relaxed text-tertiary">
                    Recent shows are free for everyone. Join Plus and the older ones, this one included, play right now.
                  </p>
                  {plusPurchasable && !plus && (
                    <motion.button
                      whileTap={reduce ? undefined : { scale: 0.97 }}
                      onClick={() => openPlusPaywall('replay')}
                      className="glimmer btn-couture no-select mt-4 min-h-[48px] overflow-hidden px-6 text-[14px]"
                    >
                      Join Plus · $7.99/mo
                    </motion.button>
                  )}
                </>
              ) : (
                <>
                  <span className="text-white/20"><ReplayGlyph size={30} /></span>
                  <p className="mt-3 text-[15px] font-bold text-white">That replay isn&apos;t here</p>
                  <p className="mt-1 text-[12px] text-tertiary">It may have been taken down.</p>
                  <button type="button" onClick={() => goBack('/')} className="mt-4 min-h-[44px] text-[13px] font-bold text-gold-300">
                    Go back
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* ─── Who + what + the gift ─── */}
        {data && (
          <div className="mx-auto max-w-[630px] px-4">
            <div className="mt-3.5 flex items-start gap-3">
              <Link href={data.creatorUsername ? `/profile/${data.creatorUsername}` : '/replays'} className="shrink-0">
                <Portrait src={data.creatorAvatarUrl} size={40} accent="#F5C044" ring />
              </Link>
              <div className="min-w-0 flex-1">
                <h1 className="line-clamp-2 text-[17px] font-extrabold leading-tight tracking-[-0.01em] text-white">
                  {data.title}
                </h1>
                <p className="mt-0.5 truncate text-[12px] text-tertiary">
                  {data.creatorName}
                  {endedLabel(data.endedAt) ? ` · ${endedLabel(data.endedAt)}` : ''}
                </p>
              </div>
              {giftable && (
                <motion.button
                  whileTap={reduce ? undefined : { scale: 0.95 }}
                  onClick={() => setShowGift(true)}
                  className="glimmer btn-couture no-select flex min-h-[44px] shrink-0 items-center gap-1.5 overflow-hidden !px-4 text-[13px]"
                >
                  <Gift className="h-4 w-4" aria-hidden />
                  Gift
                </motion.button>
              )}
            </div>

            <p className="mt-2.5 text-[11px] leading-relaxed text-tertiary">
              A gift here lands the second {data.creatorName.split(/\s+/)[0]} looks — and shows on the wall now.
            </p>

            {/* ─── The wall, right under the show it belongs to ─── */}
            {data.creatorUsername && (
              <div className="mt-4">
                <GiftWall
                  username={data.creatorUsername}
                  creatorName={data.creatorName}
                  refreshKey={wallKey}
                  onGift={() => setShowGift(true)}
                />
              </div>
            )}
          </div>
        )}

        {toast && (
          <div
            role="status"
            className="pointer-events-none fixed bottom-24 left-1/2 z-40 -translate-x-1/2 rounded-full border border-gold-400/35 bg-ink-950/90 px-4 py-2 text-[13px] font-semibold text-gold-400 backdrop-blur-xl"
          >
            {toast}
          </div>
        )}

        {data && giftable && (
          <OffStageGiftSheet
            open={showGift}
            onClose={() => setShowGift(false)}
            creatorId={data.creatorId as string}
            creatorUserId={creatorUser as string}
            creatorName={data.creatorName}
            creatorAvatarUrl={data.creatorAvatarUrl}
            surface="replay"
            onSent={({ giftType }) => {
              setWallKey((k) => k + 1);
              setToast(`You sent a ${getGift(giftType).label}`);
            }}
          />
        )}
      </div>
    </>
  );
}
