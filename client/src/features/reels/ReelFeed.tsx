import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { ChevronLeft } from 'lucide-react';
import { isHouseAccount } from '@/lib/shows';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { goBack } from '@/lib/back';
import { apiFetch } from '@/utils/api';
import { ReelCard, type ReelData } from './ReelCard';
import { ReelComments } from './ReelComments';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export function ReelFeed({ seedReel, showBack = false }: { seedReel?: ReelData; showBack?: boolean }) {
  const router = useRouter();
  const [reels, setReels] = useState<ReelData[]>(seedReel ? [seedReel] : []);
  const [activeIndex, setActiveIndex] = useState(0);
  // Trails activeIndex until the scroll has come to rest, so cards and video
  // players are built after a swipe lands instead of in the middle of it.
  const [settledIndex, setSettledIndex] = useState(0);
  const [showComments, setShowComments] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const watchStartRef = useRef<number>(Date.now());
  const activeIndexRef = useRef(0);
  const reelsRef = useRef<ReelData[]>([]);
  // Seed the "seen" set so a deep-linked reel isn't duplicated by /suggested.
  const seenIdsRef = useRef(new Set<string>(seedReel ? [seedReel.id] : []));

  activeIndexRef.current = activeIndex;
  reelsRef.current = reels;
  const viewCountRef = useRef(new Map<string, number>()); // track replay count per reel

  // Following, once for the whole feed: every card of one creator agrees.
  const [followed, setFollowed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!localStorage.getItem('token')) return;
    apiFetch<{ following: string[] }>('/api/feed/following')
      .then((d) => setFollowed((f) => ({ ...Object.fromEntries((d.following || []).map((id) => [id, true])), ...f })))
      .catch(() => {});
  }, []);
  function toggleFollow(creatorId: string) {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    const next = !followed[creatorId];
    setFollowed((f) => ({ ...f, [creatorId]: next }));
    apiFetch('/api/feed/follow', { method: 'POST', body: JSON.stringify({ creatorId }) })
      .catch(() => setFollowed((f) => ({ ...f, [creatorId]: !next })));
  }

  const [loaded, setLoaded] = useState(false);
  const fetchReels = useCallback(async () => {
    try {
      const data = await apiFetch<{ reels: ReelData[] }>('/api/reels/suggested');
      const unique = dedupeReels(data.reels || [], seenIdsRef.current);
      // Opened on one clip: it stays first and the rest follow.
      setReels((prev) => [...prev, ...unique]);
    } catch {}
    setLoaded(true);
  }, []);

  // Once, also when React runs effects twice in development: the second run
  // would find every clip already seen.
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; fetchReels(); } }, [fetchReels]);

  // More, by date, from the newest down. A page can hold nothing new (the
  // suggested clips are in it too), so keep going until one does.
  const cursorRef = useRef<string | null | undefined>(undefined);
  const loadMore = useCallback(async () => {
    if (loadingMore || cursorRef.current === null) return;
    setLoadingMore(true);
    try {
      for (let page = 0; page < 5; page++) {
        const at: string = cursorRef.current ? `&cursor=${cursorRef.current}` : '';
        const data = await apiFetch<{ reels: ReelData[]; nextCursor: string | null }>(`/api/reels?limit=20${at}`);
        cursorRef.current = data.nextCursor ?? null;
        const unique = dedupeReels(data.reels || [], seenIdsRef.current);
        if (unique.length > 0) setReels((prev) => [...prev, ...unique]);
        if (unique.length > 0 || !cursorRef.current) break;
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
    if (loaded && activeIndex >= reels.length - 3) loadMore();
  }, [activeIndex, reels.length, loadMore, loaded]);

  if (reels.length === 0) {
    return (
      <div className="min-h-[100dvh] bg-ground px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 64px)' }}>
        <Back />
        {loaded && <EmptyLine title="Nothing to watch yet" detail="New clips come here." action={{ label: 'Go to Home', href: '/' }} />}
      </div>
    );
  }

  return (
    <>
      {showBack && <Back />}

      <div
        ref={containerRef}
        className="scrollbar-hide h-[100dvh] snap-y snap-mandatory overflow-y-scroll overscroll-none bg-ground"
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
                  following={!!followed[reel.creatorId]}
                  onFollow={() => toggleFollow(reel.creatorId)}
                  onComment={() => setShowComments(true)}
                  onBlocked={(creatorId) => setReels(prev => prev.filter(r => r.creatorId !== creatorId))}
                />
              ) : (
                // Placeholder for non-rendered reels (maintains scroll position)
                <div className="h-full w-full bg-ground" />
              )}
            </div>
          );
        })}
      </div>

      {reels[activeIndex] && (
        <ReelComments
          open={showComments}
          reelId={reels[activeIndex].id}
          onClose={() => setShowComments(false)}
          onAdded={() => setReels((prev) => prev.map((r, i) => (i === activeIndexRef.current ? { ...r, commentsCount: r.commentsCount + 1 } : r)))}
        />
      )}

      {/* App navigation (bottom tab bar) renders once in _app — always present here. */}
    </>
  );
}

/** Rides on the picture's top scrim, like the row on Home. */
function Back() {
  return (
    <div className="pointer-events-none fixed inset-x-0 z-40 mx-auto max-w-[430px] px-1.5" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>
      <button type="button" onClick={() => goBack('/')} aria-label="Back" className="top-action pointer-events-auto !text-[#fff]">
        <ChevronLeft aria-hidden className="h-[26px] w-[26px]" strokeWidth={1.9} />
      </button>
    </div>
  );
}

/** Only clips not shown yet, and in each batch real people before our own channels. */
function dedupeReels(newReels: ReelData[], seenIds: Set<string>): ReelData[] {
  const unique: ReelData[] = [];
  for (const r of newReels) {
    if (!seenIds.has(r.id)) {
      seenIds.add(r.id);
      unique.push(r);
    }
  }
  return [...unique.filter((r) => !isHouseAccount(r.creator?.username)), ...unique.filter((r) => isHouseAccount(r.creator?.username))];
}
