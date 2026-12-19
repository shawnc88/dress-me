import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Radio, RefreshCw, ArrowLeft } from 'lucide-react';
import { ReelCard } from './ReelCard';
import { ReelComments } from './ReelComments';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface ReelData {
  id: string;
  creatorId: string;
  videoUrl: string;
  muxPlaybackId?: string;
  caption?: string;
  hashtags: string[];
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  viewsCount: number;
  creator: { id: string; username: string; displayName: string; avatarUrl?: string } | null;
}

export function ReelFeed({ seedReel, showBack = false }: { seedReel?: ReelData; showBack?: boolean }) {
  const router = useRouter();
  const [reels, setReels] = useState<ReelData[]>(seedReel ? [seedReel] : []);
  const [activeIndex, setActiveIndex] = useState(0);
  // Trails activeIndex until the scroll has come to rest, so cards and video
  // players are built after a swipe lands instead of in the middle of it.
  const [settledIndex, setSettledIndex] = useState(0);
  const [showComments, setShowComments] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const watchStartRef = useRef<number>(Date.now());
  const activeIndexRef = useRef(0);
  const reelsRef = useRef<ReelData[]>([]);
  // Seed the "seen" set so a deep-linked reel isn't duplicated by /suggested.
  const seenIdsRef = useRef(new Set<string>(seedReel ? [seedReel.id] : []));

  function goBack() {
    if (window.history.length > 1) router.back();
    else router.push('/');
  }

  activeIndexRef.current = activeIndex;
  reelsRef.current = reels;
  const viewCountRef = useRef(new Map<string, number>()); // track replay count per reel

  const fetchReels = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    const token = localStorage.getItem('token');
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    try {
      const res = await fetch(`${API_URL}/api/reels/suggested`, { headers });
      const data = await res.json();
      if (data?.reels) {
        if (refresh) {
          seenIdsRef.current.clear();
          if (seedReel) seenIdsRef.current.add(seedReel.id);
        }
        const unique = dedupeReels(data.reels, seenIdsRef.current);
        // When deep-linked to a specific reel, keep it first and append the rest.
        setReels(prev => (seedReel && !refresh) ? [...prev, ...unique] : unique);
        if (refresh) setActiveIndex(0);
      }
    } catch {}
    setRefreshing(false);
  }, [seedReel]);

  useEffect(() => { fetchReels(); }, [fetchReels]);

  // Infinite scroll
  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    const currentReels = reelsRef.current;
    if (currentReels.length === 0) return;
    setLoadingMore(true);
    try {
      const lastId = currentReels[currentReels.length - 1].id;
      const res = await fetch(`${API_URL}/api/reels?cursor=${lastId}&limit=10`);
      const data = await res.json();
      if (data?.reels?.length) {
        const unique = dedupeReels(data.reels, seenIdsRef.current);
        if (unique.length > 0) setReels(prev => [...prev, ...unique]);
      }
    } catch {}
    setLoadingMore(false);
  }, [loadingMore]);

  // Snap scroll observer
  useEffect(() => {
    const container = containerRef.current;
    if (!container || reels.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          // isIntersecting is true for a reel that is merely leaving the
          // screen; only the one that fills most of it is the active reel.
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const idx = Number(entry.target.getAttribute('data-index'));
            if (!isNaN(idx)) setActiveIndex(idx);
          }
        }
      },
      { root: container, threshold: 0.6 }
    );

    const children = container.querySelectorAll('[data-index]');
    children.forEach(child => observer.observe(child));
    return () => observer.disconnect();
  }, [reels]);

  // The scroll is "at rest" once no scroll event has arrived for a moment.
  const hasReels = reels.length > 0;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const rest = () => setSettledIndex(activeIndexRef.current);
    const onScroll = () => { if (t) clearTimeout(t); t = setTimeout(rest, 140); };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => { container.removeEventListener('scroll', onScroll); if (t) clearTimeout(t); };
  }, [hasReels]);
  // Index changes that involve no scrolling (refresh, a creator removed).
  useEffect(() => {
    const t = setTimeout(() => setSettledIndex(activeIndexRef.current), 600);
    return () => clearTimeout(t);
  }, [activeIndex]);

  // Watch time tracking
  useEffect(() => {
    watchStartRef.current = Date.now();
    return () => {
      const watchTimeMs = Date.now() - watchStartRef.current;
      const reel = reelsRef.current[activeIndexRef.current];
      if (!reel || watchTimeMs < 500) return;
      const token = localStorage.getItem('token');
      fetch(`${API_URL}/api/reels/${reel.id}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ watchTimeMs }),
      }).catch(() => {});
      // Track replay signal
      const views = viewCountRef.current.get(reel.id) || 0;
      viewCountRef.current.set(reel.id, views + 1);
      const isReplay = views > 0;

      if (token) {
        fetch(`${API_URL}/api/feed/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            contentId: reel.id, contentType: 'reel', creatorId: reel.creatorId,
            event: isReplay ? 'replay' : watchTimeMs < 2000 ? 'skip' : 'view', watchTimeMs,
          }),
        }).catch(() => {});
      }
    };
  }, [activeIndex]);

  // Load more when near end
  useEffect(() => {
    if (reels.length > 0 && activeIndex >= reels.length - 3) loadMore();
  }, [activeIndex, reels.length, loadMore]);

  if (reels.length === 0) {
    return (
      <div className="relative flex items-center justify-center h-[100dvh] surface-cinema bg-surface-dark">
        <BackButton onClick={goBack} />
        <div className="text-center animate-rise motion-reduce:animate-none px-8">
          <div className="w-16 h-16 rounded-2xl bg-brand-500/10 border border-brand-500/25 shadow-glow-sm flex items-center justify-center mx-auto mb-4">
            <Radio className="w-8 h-8 text-brand-400" />
          </div>
          <p className="text-white font-bold text-base mb-1">Nothing live yet</p>
          <p className="text-tertiary text-sm">Your feed is warming up — check back soon.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Pull to refresh indicator */}
      {refreshing && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50">
          <RefreshCw className="w-5 h-5 text-brand-500 animate-spin" />
        </div>
      )}

      {showBack && <BackButton onClick={goBack} />}

      <div
        ref={containerRef}
        className="surface-cinema h-[100dvh] overflow-y-scroll overscroll-none snap-y snap-mandatory scrollbar-hide bg-black"
      >
        {reels.map((reel, i) => {
          // Build the reel on screen and its neighbours; the window moves once
          // the scroll rests, so nothing is created mid-swipe.
          const shouldRender = Math.abs(i - settledIndex) <= 1 || Math.abs(i - activeIndex) <= 1;
          return (
            <div
              key={reel.id}
              data-index={i}
              className="h-[100dvh] w-full snap-start snap-always flex-shrink-0"
            >
              {shouldRender ? (
                <ReelCard
                  reel={reel}
                  isActive={i === activeIndex}
                  onComment={() => setShowComments(true)}
                  onBlocked={(creatorId) => setReels(prev => prev.filter(r => r.creatorId !== creatorId))}
                />
              ) : (
                // Placeholder for non-rendered reels (maintains scroll position)
                <div className="w-full h-full bg-black" />
              )}
            </div>
          );
        })}
      </div>

      {showComments && reels[activeIndex] && (
        <ReelComments reelId={reels[activeIndex].id} onClose={() => setShowComments(false)} />
      )}

      {/* App navigation (bottom tab bar) renders once in _app — always present here. */}
    </>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-label="Go back"
      className="fixed top-4 left-3 z-50 w-10 h-10 min-w-[44px] min-h-[44px] rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center safe-area-pt active:scale-90 transition-transform"
    >
      <ArrowLeft className="w-5 h-5 text-white" />
    </button>
  );
}

function dedupeReels(newReels: ReelData[], seenIds: Set<string>): ReelData[] {
  const unique: ReelData[] = [];
  for (const r of newReels) {
    if (!seenIds.has(r.id)) {
      seenIds.add(r.id);
      unique.push(r);
    }
  }
  return unique;
}
