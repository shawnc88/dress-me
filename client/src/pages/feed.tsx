import { useAuthStore } from '@/store/authStore';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useState, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { motion, AnimatePresence } from 'framer-motion';
import { fetchWithTimeout } from '@/utils/api';
import { FloatingActions } from '@/components/ui/FloatingActions';
import { ChatOverlay } from '@/components/chat/ChatOverlay';
import { GiftPanel } from '@/components/video/GiftPanel';
import {
  ChevronLeft, X, Eye, Clock, Radio, Volume2, VolumeX,
} from 'lucide-react';

const MuxPlayer = dynamic(() => import('@mux/mux-player-react'), { ssr: false });

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface StreamItem {
  id: string;
  title: string;
  description: string | null;
  status: string;
  streamType: string;
  viewerCount: number;
  peakViewers: number;
  muxPlaybackId: string | null;
  startedAt: string | null;
  creator: {
    id: string;
    category?: string;
    user: { username: string; displayName: string; avatarUrl: string | null };
  };
}

export default function FeedPage() {
  const router = useRouter();
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showGifts, setShowGifts] = useState(false);
  const [showChat, setShowChat] = useState(true);
  const [liked, setLiked] = useState<Record<string, boolean>>({});
  const [followedMap, setFollowedMap] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    async function fetchStreams() {
      try {
        const [liveRes, scheduledRes] = await Promise.all([
          fetchWithTimeout(`${API_URL}/api/streams?status=LIVE&limit=20`),
          fetchWithTimeout(`${API_URL}/api/streams?status=SCHEDULED&limit=10`),
        ]);
        const liveData = liveRes.ok ? await liveRes.json() : { streams: [] };
        const scheduledData = scheduledRes.ok ? await scheduledRes.json() : { streams: [] };
        const all = [...(liveData.streams || []), ...(scheduledData.streams || [])];
        setStreams(all);
      } catch {
        // Silently fail
      } finally {
        setLoading(false);
      }
    }
    fetchStreams();
  }, []);

  // Snap scroll observer
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const index = Number(entry.target.getAttribute('data-index'));
            if (!isNaN(index)) setActiveIndex(index);
          }
        });
      },
      { root: container, threshold: 0.6 }
    );

    const items = container.querySelectorAll('[data-index]');
    items.forEach((item) => observer.observe(item));

    return () => observer.disconnect();
  }, [streams]);

  const activeStream = streams[activeIndex];

  if (loading) {
    return (
      <div className="fixed inset-0 bg-ink-950 celebration-canvas flex items-center justify-center">
        <div className="relative w-12 h-12 pointer-events-none" aria-hidden>
          <div className="absolute inset-0 rounded-full gradient-celebration opacity-30 blur-xl animate-glow-breathe" />
          <div className="absolute inset-1.5 rounded-full border-2 border-brand-500 border-t-transparent animate-spin" />
        </div>
      </div>
    );
  }

  if (streams.length === 0) {
    const role = useAuthStore.getState().user?.role;
    const mayGoLive = role === 'CREATOR' || role === 'ADMIN';
    return (
      <div className="fixed inset-0 bg-ink-950 celebration-canvas flex flex-col items-center justify-center text-center px-6">
        <div className="w-16 h-16 rounded-2xl bg-brand-500/10 border border-brand-500/25 shadow-glow-sm flex items-center justify-center mb-4">
          <Radio className="w-8 h-8 text-brand-400" />
        </div>
        <h2 className="text-white text-xl font-extrabold tracking-tight mb-2">Nobody&apos;s live yet</h2>
        <p className="text-tertiary text-sm mb-6">Be the first to go live for your people.</p>
        <button onClick={() => router.push(mayGoLive ? '/dashboard/go-live' : '/become-creator')} className="q-btn q-btn-gold !px-7">
          {mayGoLive ? 'Go live' : 'Become a creator'}
        </button>
      </div>
    );
  }

  return (
    <>
      <Head>
        <title>Live Feed - Be With Me</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
      </Head>

      {/* Full-screen snap-scroll container */}
      <div
        ref={containerRef}
        className="fixed inset-0 bg-black overflow-y-scroll snap-y snap-mandatory scrollbar-hide"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {streams.map((stream, index) => (
          <FeedItem
            key={stream.id}
            stream={stream}
            index={index}
            isActive={index === activeIndex}
            isLiked={!!liked[stream.id]}
            onLike={() => setLiked((prev) => ({ ...prev, [stream.id]: !prev[stream.id] }))}
            onGift={() => setShowGifts(true)}
            showChat={showChat}
            onToggleChat={() => setShowChat(!showChat)}
            isFollowing={!!followedMap[stream.creator.id]}
            onToggleFollow={async () => {
              const token = localStorage.getItem('token');
              if (!token) { router.push('/auth/login'); return; }
              const creatorId = stream.creator.id;
              const prev = !!followedMap[creatorId];
              setFollowedMap((m) => ({ ...m, [creatorId]: !prev }));
              try {
                const res = await fetch(`${API_URL}/api/feed/follow`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ creatorId }),
                });
                if (!res.ok) throw new Error('Follow failed');
                const data = await res.json();
                setFollowedMap((m) => ({ ...m, [creatorId]: !!data.followed }));
              } catch {
                setFollowedMap((m) => ({ ...m, [creatorId]: prev }));
              }
            }}
          />
        ))}
      </div>

      {/* Fixed top bar */}
      <div className="fixed top-0 left-0 right-0 z-40 safe-area-pt">
        <div className="flex items-center justify-between px-4 py-3">
          <motion.button
            whileTap={{ scale: 0.9 }}
            onClick={() => goBack('/')}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <span className="w-9 h-9 rounded-full bg-black/40 backdrop-blur-sm flex items-center justify-center">
              <ChevronLeft className="w-5 h-5 text-white" />
            </span>
          </motion.button>

          <div className="flex items-center gap-3">
            <span className="text-primary text-xs font-medium">
              {activeIndex + 1} / {streams.length}
            </span>
            <motion.button
              whileTap={{ scale: 0.9 }}
              onClick={() => router.push('/')}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              <span className="w-9 h-9 rounded-full bg-black/40 backdrop-blur-sm flex items-center justify-center">
                <X className="w-5 h-5 text-white" />
              </span>
            </motion.button>
          </div>
        </div>
      </div>

      {/* Gift panel bottom sheet */}
      <AnimatePresence>
        {showGifts && activeStream && (
          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 25 }}
            className="fixed bottom-0 left-0 right-0 z-[60]"
          >
            <div className="relative bg-ink-950/95 backdrop-blur-2xl rounded-t-3xl border-t border-white/10 p-6 max-h-[50vh]">
              <div className="pointer-events-none absolute top-0 inset-x-8 h-px bg-gradient-to-r from-brand-500/40 via-accent-violet/40 to-accent-cyan/40" aria-hidden />
              <div className="w-10 h-1 bg-white/15 rounded-full mx-auto mb-4" />
              <GiftPanel streamId={activeStream.id} onClose={() => setShowGifts(false)} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/* ─── Individual Feed Item (Full Screen) ─── */
function FeedItem({
  stream,
  index,
  isActive,
  isLiked,
  onLike,
  onGift,
  showChat,
  onToggleChat,
  isFollowing,
  onToggleFollow,
}: {
  stream: StreamItem;
  index: number;
  isActive: boolean;
  isLiked: boolean;
  onLike: () => void;
  onGift: () => void;
  showChat: boolean;
  onToggleChat: () => void;
  isFollowing: boolean;
  onToggleFollow: () => void;
}) {
  const isLive = stream.status === 'LIVE';
  const uptime = stream.startedAt
    ? Math.round((Date.now() - new Date(stream.startedAt).getTime()) / 60000)
    : 0;
  // Fall back to the poster if a LIVE stream isn't actually broadcasting, rather
  // than let MuxPlayer hang on "video is not currently available".
  const [offline, setOffline] = useState(false);
  const playingRef = useRef(false);
  // Idle live streams don't always fire an error — time out to offline if the
  // active stream hasn't reached playback within 8s.
  useEffect(() => {
    if (!isActive || !isLive || !stream.muxPlaybackId || offline) return;
    const t = setTimeout(() => { if (!playingRef.current) setOffline(true); }, 8000);
    return () => clearTimeout(t);
  }, [isActive, isLive, offline, stream.muxPlaybackId]);

  return (
    <div
      data-index={index}
      className="relative w-full h-[100dvh] snap-start snap-always flex-shrink-0"
    >
      {/* Video / Thumbnail background */}
      <div className="absolute inset-0 z-0">
        {/* Gradient base — never a blank/black "unavailable" screen. */}
        <div className="absolute inset-0 bg-gradient-to-br from-brand-900 via-accent-violet/40 to-black" />

        {/* Poster (hides itself if the thumbnail 404s). */}
        {stream.muxPlaybackId && (
          <img
            src={`https://image.mux.com/${stream.muxPlaybackId}/thumbnail.jpg?time=5&width=720&height=1280&fit_mode=crop`}
            alt={stream.title}
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
            className="absolute inset-0 w-full h-full object-cover"
          />
        )}

        {/* Player — only while active and until it errors. */}
        {stream.muxPlaybackId && isActive && !offline && (
          <MuxPlayer
            playbackId={stream.muxPlaybackId}
            streamType={isLive ? 'live' : 'on-demand'}
            autoPlay={isActive ? 'muted' : false}
            playsInline
            loop={!isLive}
            {...(isLive ? { targetLiveWindow: 6 } : {})}
            onPlaying={() => { playingRef.current = true; }}
            onError={() => setOffline(true)}
            style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' } as any}
            primaryColor="#ec4899"
            accentColor="#8b5cf6"
          />
        )}

        {/* No playback available yet. */}
        {!stream.muxPlaybackId && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Radio className="w-20 h-20 text-white/10" />
          </div>
        )}
        {isLive && offline && (
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex justify-center pointer-events-none px-8">
            <span className="inline-flex items-center gap-2 rounded-full bg-black/40 backdrop-blur-md border border-white/10 px-4 py-2 text-sm font-semibold text-primary">
              <span className="w-2 h-2 rounded-full bg-live animate-pulse" /> Live starting soon
            </span>
          </div>
        )}
      </div>

      {/* Gradient overlays */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-0 left-0 right-0 h-40 bg-gradient-to-b from-black/60 to-transparent" />
        <div className="absolute bottom-0 left-0 right-0 h-72 bg-gradient-to-t from-black/90 via-black/40 to-transparent" />
      </div>

      {/* Live badge */}
      {isLive && (
        <div className="absolute top-16 left-4 z-20 flex items-center gap-2">
          <div className="flex items-center gap-2 bg-black/40 backdrop-blur-md rounded-full px-3 py-1.5 shadow-glow-live">
            <span className="flex items-center gap-1.5 text-xs font-bold text-live">
              <span className="w-2 h-2 bg-live rounded-full animate-pulse" />
              LIVE
            </span>
            <span className="text-tertiary text-xs">|</span>
            <span className="flex items-center gap-1 text-primary text-xs">
              <Eye className="w-3 h-3" />
              {stream.viewerCount.toLocaleString()}
            </span>
            <span className="text-tertiary text-xs">|</span>
            <span className="flex items-center gap-1 text-primary text-xs">
              <Clock className="w-3 h-3" />
              {uptime}m
            </span>
          </div>
        </div>
      )}

      {/* Right side floating actions */}
      <div className="absolute right-3 bottom-56 z-30">
        <FloatingActions
          liked={isLiked}
          likeCount={stream.peakViewers}
          onLike={onLike}
          onComment={onToggleChat}
          onGift={onGift}
          showFollow
        />
      </div>

      {/* Bottom: creator info + stream details */}
      <div className="absolute bottom-0 left-0 right-16 z-20 px-4 pb-8 safe-area-pb">
        {/* Creator info */}
        <div className="flex items-center gap-2.5 mb-3">
          <div className={`w-10 h-10 rounded-full overflow-hidden flex-shrink-0 border-2 ${isLive ? 'border-live' : 'border-white/30'}`}>
            {stream.creator.user.avatarUrl ? (
              <img src={stream.creator.user.avatarUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full bg-brand-500/30 flex items-center justify-center text-xs font-bold text-white">
                {stream.creator.user.displayName.charAt(0)}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-white text-sm font-bold">@{stream.creator.user.username}</p>
            <p className="text-tertiary text-xs">{stream.creator.user.displayName}</p>
          </div>
          <button
            onClick={onToggleFollow}
            className={`ml-auto min-h-[44px] px-4 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
              isFollowing
                ? 'border-white/10 text-secondary bg-white/5'
                : 'border-white/30 text-white hover:bg-white/10'
            }`}
          >
            {isFollowing ? 'Following' : 'Follow'}
          </button>
        </div>

        {/* Title + description */}
        <h3 className="text-white font-semibold text-base mb-1">{stream.title}</h3>
        {stream.description && (
          <p className="text-secondary text-sm line-clamp-2 mb-3">{stream.description}</p>
        )}

        {/* Chat overlay */}
        <AnimatePresence>
          {showChat && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="h-36 overflow-hidden"
            >
              <ChatOverlay streamId={stream.id} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
