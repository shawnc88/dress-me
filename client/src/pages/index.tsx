import Head from 'next/head';
import { SeoHead } from '@/components/seo/SeoHead';
import { HomeSeoIntro, HOME_H1 } from '@/components/seo/HomeSeoIntro';
import { useRouter } from 'next/router';
import { memo, useEffect, useLayoutEffect, useMemo, useState, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { motion, useMotionValue, animate, useReducedMotion } from 'framer-motion';
import { TOUR_ID, tourFirst, tourWatched, wantsTour } from '@/lib/tour';
import { ClipApron, ClipMoreSheet, Note, SoundButton, lengthLabel, mixByDate, muxStill, shareLink } from '@/components/home/ClipApron';
import { LivePreview, LiveTab, type Tile } from '@/components/home/LiveTab';
import { FOLLOWED_EVENT } from '@/lib/bannerQueue';
import { NewHere, useNewcomers, useRecentPosters, type Newcomer } from '@/components/home/NewHere';
import { NextShowStrip } from '@/components/home/NextShowStrip';
import { Stage } from '@/components/stage/Stage';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { personHue } from '@/lib/hue';
import { Face } from '@/components/ui/Face';
import { Row } from '@/components/ui/Row';
import { previewStart, recordingStill, skipOpening } from '@/lib/recordingStill';
import { cardVideo, playAloud } from '@/components/video/roomVideo';
import { tapHeart } from '@/components/ui/HeartTapOverlay';
import { GiftButton, HeartButton } from '@/components/home/Hearts';
import { goSignIn } from '@/lib/signIn';
import { fetchShows, fetchWasLive, firstName, formatShow, isHouseAccount, recordingGone, showState, wasLiveLabel, type Show, type WasLive } from '@/lib/shows';
import { getStoredUser } from '@/utils/authUser';
import { haptic } from '@/utils/native';
import { myHearts, saveHeart } from '@/lib/myHearts';
import { apiFetch } from '@/utils/api';

const MuxPlayer = dynamic(() => import('@mux/mux-player-react'), { ssr: false });
// Nothing below is on screen at first paint: sheets that open on a tap and the
// two side pages. They download after the feed is up instead of before it.
const ReportSheet = dynamic(() => import('@/components/ui/ReportSheet').then((m) => m.ReportSheet), { ssr: false });
const ReelComments = dynamic(() => import('@/features/reels/ReelComments').then((m) => m.ReelComments), { ssr: false });
const OffStageGiftSheet = dynamic(() => import('@/components/gift/OffStageGiftSheet'), { ssr: false });
const StudioHub = dynamic(() => import('@/components/studio/StudioHub').then((m) => m.StudioHub), { ssr: false });
const MessagesInboxPanel = dynamic(() => import('@/components/messages/MessagesInboxPanel').then((m) => m.MessagesInboxPanel), { ssr: false });

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SITE_URL = 'https://bewithme.live';

interface FeedItem {
  id: string;
  /** live: a room. clip: a video. photo: a photo post. waslive: a recording of a show. */
  kind: 'live' | 'clip' | 'photo' | 'waslive';
  creatorId: string;
  /** The creator's user id, where the server sends it. */
  userId?: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  /** Caption, or a show's title. */
  text: string | null;
  hashtags: string[];
  playbackId: string | null;
  videoUrl: string | null;
  /** What to show until the video plays. */
  still: string | null;
  musicUrl: string | null;
  musicTitle: string | null;
  likes: number;
  /** The viewer's own like was already in `likes` when this was loaded. */
  liked?: boolean;
  gifts?: number;
  comments: number;
  /** When it was posted, or when the show ended. */
  at: number;
  show?: Show;
  wasLive?: WasLive;
}

type FeedTab = 'for_you' | 'following' | 'live';
const TABS: FeedTab[] = ['for_you', 'following', 'live'];
const asTab = (v: unknown): FeedTab | null => (TABS.includes(v as FeedTab) ? (v as FeedTab) : null);

interface Shows { live: Show[]; upcoming: Show[] }

// Session-scoped: coming back to Home paints the last feed at once while a
// fresh load runs behind it. Memory only, so nothing outlives a sign-out.
let cache: { token: string | null; tab: FeedTab; feed: FeedItem[]; shows: Shows | null } | null = null;

const DAY = 24 * 60 * 60 * 1000;
const STRIP_KEY = 'bwm:next-show-strip';

/** What the ranking calls each kind of card. A recording has no name there, so it is never reported. */
const EVENT_TYPE = { live: 'stream', clip: 'reel', photo: 'post', waslive: null } as const;

// Without a `time`, a room on air answers with its newest picture.
const liveItem = (s: Show): FeedItem => ({
  id: s.id, kind: 'live', creatorId: s.creator.creatorId, userId: s.creator.userId, username: s.creator.username,
  displayName: s.creator.displayName, avatarUrl: s.creator.avatarUrl, text: s.title, hashtags: [],
  playbackId: s.playbackId, videoUrl: null, still: s.thumbnailUrl || recordingStill(s.playbackId), musicUrl: null, musicTitle: null,
  ...(s.hearts ?? { likes: 0 }), comments: 0, at: 0, show: s,
});

const clipItem = (r: any): FeedItem => ({
  id: r.id, kind: 'clip', creatorId: r.creatorId, userId: r.creator?.id, username: r.creator?.username || '',
  displayName: r.creator?.displayName || r.creator?.username || '', avatarUrl: r.creator?.avatarUrl || null,
  text: r.caption || null, hashtags: r.hashtags || [], playbackId: r.muxPlaybackId || null, videoUrl: r.videoUrl || null,
  still: r.thumbnailUrl || muxStill(r.muxPlaybackId), musicUrl: r.musicTrackUrl || null, musicTitle: r.musicTrackTitle || null,
  likes: r.likesCount || 0, liked: !!r.liked, gifts: r.giftCount || 0, comments: r.commentsCount || 0, at: Date.parse(r.createdAt) || 0,
});

const photoItem = (p: any): FeedItem => ({
  id: p.id, kind: 'photo', creatorId: p.creatorId, userId: p.creator?.id, username: p.creator?.username || '',
  displayName: p.creator?.displayName || p.creator?.username || '', avatarUrl: p.creator?.avatarUrl || null,
  text: p.caption || null, hashtags: [], playbackId: null, videoUrl: null, still: p.imageUrl, musicUrl: null, musicTitle: null,
  likes: p.likesCount || 0, comments: p.commentsCount || 0, at: Date.parse(p.createdAt) || 0,
});

const wasLiveItem = (w: WasLive): FeedItem => ({
  id: w.id, kind: 'waslive', creatorId: w.creator.creatorId, userId: w.creator.userId, username: w.creator.username, displayName: w.creator.displayName,
  avatarUrl: w.creator.avatarUrl, text: w.title, hashtags: [], playbackId: w.playbackId, videoUrl: null,
  still: w.thumbnailUrl || recordingStill(w.playbackId), musicUrl: null, musicTitle: null, likes: w.likes || 0, liked: !!w.liked, gifts: w.gifts || 0, comments: 0,
  at: Date.parse(w.endedAt) || 0, wasLive: w,
});

/** Everything to watch, in order. `onLate` gets the list again if the recordings were slow. Throws when nothing answers. */
async function fetchFeed(onLate: (items: FeedItem[]) => void): Promise<FeedItem[]> {
  const recordings = fetchWasLive().catch(() => [] as WasLive[]);
  const [ranked, newest] = await Promise.allSettled([
    apiFetch('/api/feed/personalized'),
    apiFetch('/api/reels?limit=40'),
  ]);
  if (ranked.status === 'rejected' && newest.status === 'rejected') throw ranked.reason;
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  const add = (i: FeedItem) => { if (i.username && !seen.has(i.id)) { seen.add(i.id); items.push(i); } };
  if (ranked.status === 'fulfilled') {
    (ranked.value.forYou || []).map(clipItem).forEach(add);
    (ranked.value.photoPosts || [])
      .filter((p: any) => /^(https?:\/\/|data:image\/)/.test(p.imageUrl || '') && p.creatorId)
      .map(photoItem).forEach(add);
  }
  if (newest.status === 'fulfilled') (newest.value.reels || []).map(clipItem).forEach(add);
  const tour = wantsTour()
    ? items.find((i) => i.id === TOUR_ID) ?? await apiFetch(`/api/reels/${TOUR_ID}`).then((d) => clipItem(d.reel)).catch(() => null)
    : null;
  // The clips are here. Give the recordings a moment more, then paint without them.
  const quick = await Promise.race([recordings, new Promise<null>((r) => setTimeout(() => r(null), 1200))]);
  if (quick) quick.map(wasLiveItem).forEach(add);
  else recordings.then((late) => { if (late.length) { late.map(wasLiveItem).forEach(add); onLate(tourFirst(mixByDate(items), tour)); } });
  return tourFirst(mixByDate(items), tour);
}

const sameIds = (a: { id: string }[] | null | undefined, b: { id: string }[]) =>
  !!a && a.length === b.length && a.every((x, i) => x.id === b[i].id);

// Horizontal pages: 0 = Messages, 1 = Feed, 2 = Create.
const PAGE_MESSAGES = 0;
const PAGE_FEED = 1;
const PAGE_STUDIO = 2;

/** Starts a card's video, silent if the phone will not have it otherwise. */
function startCard(v: HTMLVideoElement) {
  v.play().catch((e) => { if (e?.name === 'NotAllowedError') { v.muted = true; v.play().catch(() => {}); } });
}

export default function Home() {
  const router = useRouter();
  const reduceMotion = useReducedMotion();

  /* ─── What there is to watch ─────────────────────────────────────────── */
  // null until it is known whether anyone is live: that decides where Home opens.
  const [tab, setTab] = useState<FeedTab | null>(null);
  const [feed, setFeed] = useState<FeedItem[] | null>(null);
  const [shows, setShows] = useState<Shows | null>(null);
  // Live rooms at the top of For you, fixed when the feed is loaded or the tab
  // is opened: a room that starts must not push the clip you are watching away.
  const [liveOnTop, setLiveOnTop] = useState<Show[]>([]);
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState<Set<string>>(() => new Set());
  const [me, setMe] = useState<ReturnType<typeof getStoredUser>>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2400);
    return () => clearTimeout(t);
  }, [note]);

  const loading = tab === null || (tab === 'live' ? shows === null && !failed : feed === null && !failed);
  const showsRef = useRef(shows); showsRef.current = shows;
  const feedRef = useRef(feed); feedRef.current = feed;
  const tabRef = useRef(tab); tabRef.current = tab;
  const [activeIndex, setActiveIndex] = useState(0);
  // The card the feed has come to rest on. It trails activeIndex by the length
  // of the snap animation, so the expensive work (building video players and
  // neighbouring cards) happens after the swipe lands, never during it.
  const [settledIndex, setSettledIndex] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setSettledIndex(activeIndex), 340);
    return () => clearTimeout(t);
  }, [activeIndex]);

  /* ─── Following ──────────────────────────────────────────────────────── */
  const [followed, setFollowed] = useState<Record<string, boolean>>({});
  // Who the Following tab is built from: read when it opens, so unfollowing
  // someone does not pull their clip out from under your thumb.
  const [followedHere, setFollowedHere] = useState<string[]>([]);
  const followedRef = useRef(followed); followedRef.current = followed;
  const freezeFollowed = useCallback(() => {
    setFollowedHere(Object.keys(followedRef.current).filter((id) => followedRef.current[id]));
  }, []);
  useEffect(() => {
    if (!localStorage.getItem('token')) return;
    apiFetch<{ following: string[] }>('/api/feed/following')
      .then((d) => {
        if (!Array.isArray(d?.following)) return;
        setFollowed(Object.fromEntries(d.following.map((id) => [id, true])));
        setFollowedHere(d.following);
      })
      .catch(() => {});
  }, []);
  // Followed on the drop-down card, over this screen.
  useEffect(() => {
    const onFollowed = (e: Event) => {
      const id = (e as CustomEvent<{ creatorId: string }>).detail.creatorId;
      setFollowed((prev) => ({ ...prev, [id]: true }));
    };
    window.addEventListener(FOLLOWED_EVENT, onFollowed);
    return () => window.removeEventListener(FOLLOWED_EVENT, onFollowed);
  }, []);
  const toggleFollow = useCallback((creatorId: string) => {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    const next = !followedRef.current[creatorId];
    setFollowed((prev) => ({ ...prev, [creatorId]: next }));
    apiFetch('/api/feed/follow', { method: 'POST', body: JSON.stringify({ creatorId, follow: next }) })
      .catch(() => {
        setFollowed((prev) => ({ ...prev, [creatorId]: !next }));
        setNote(next ? "Follow didn't save. Try again." : "Unfollow didn't save. Try again.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ─── The cards in this tab ──────────────────────────────────────────── */
  const items = useMemo<FeedItem[]>(() => {
    const ok = (i: FeedItem) => !blocked.has(i.creatorId);
    if (tab === 'live') return (shows?.live ?? []).map(liveItem).filter(ok);
    const mixed = (feed ?? []).filter(ok);
    const live = liveOnTop.map(liveItem).filter(ok);
    if (tab === 'following') {
      const mine = new Set(followedHere);
      return [...live, ...mixed].filter((i) => mine.has(i.creatorId));
    }
    return [...live, ...mixed];
  }, [tab, feed, shows, liveOnTop, followedHere, blocked]);

  const newcomers = useNewcomers(tab === 'following');
  const posters = useRecentPosters(tab === 'following');

  /* ─── Likes ──────────────────────────────────────────────────────────── */
  const [liked, setLiked] = useState<Record<string, boolean>>({});
  const likedRef = useRef(liked); likedRef.current = liked;
  const toggleLike = useCallback((item: FeedItem, only?: 'like') => {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    const was = likedRef.current[item.id] ?? !!item.liked;
    if (only && was) return; // a double tap likes, it never takes a like back
    setLiked((prev) => ({ ...prev, [item.id]: !was }));
    if (only) haptic('light');
    // In a live room the heart also rises for everyone who is there.
    if (item.kind === 'live' && !was) tapHeart(item.id);
    saveHeart(item.kind === 'photo' ? 'posts' : item.kind === 'clip' ? 'reels' : 'streams', item.id, !was).then((saved) => {
      if (saved === likedRef.current[item.id]) return;
      setLiked((prev) => ({ ...prev, [item.id]: saved }));
      setNote("Like didn't save. Try again.");
    });
    if (!was && EVENT_TYPE[item.kind]) {
      apiFetch('/api/feed/event', {
        method: 'POST',
        body: JSON.stringify({ contentId: item.id, contentType: EVENT_TYPE[item.kind], creatorId: item.creatorId, event: 'like' }),
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ─── The home pager ───────────────────────────────────────────────────
     The old home was a native momentum scroller (snap-y) — that's where the
     iOS rubber-band came from, and the "swipe to studio" was a bare
     router.push with no visual slide. Both are replaced by ONE controlled
     pager: transforms driven from touch, spring-snapped on release.
     - Vertical: one video per swipe (TikTok paging), zero native scroll.
     - Horizontal: Messages ← Feed → Studio, the whole screen follows the
       finger (IG structure). */
  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null); // center panel — applyFeedSound scope
  const [page, setPage] = useState(PAGE_FEED);
  // Side panels mount on first interaction so Messages doesn't fetch on boot.
  const [sideMounted, setSideMounted] = useState(false);
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const vpRef = useRef(vp); vpRef.current = vp;
  const pageRef = useRef(page); pageRef.current = page;
  const itemsLenRef = useRef(items.length); itemsLenRef.current = items.length;
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const xAnimRef = useRef<ReturnType<typeof animate> | null>(null);
  const yAnimRef = useRef<{ stop: () => void } | null>(null);
  // Release velocity (px/s) handed to the next snap spring.
  const flingRef = useRef({ vx: 0, vy: 0 });

  const settleX = useCallback((p: number, vel = 0) => {
    xAnimRef.current?.stop();
    xAnimRef.current = animate(x, -p * vpRef.current.w, reduceMotion
      ? { duration: 0 }
      : { type: 'spring', stiffness: 360, damping: 40, velocity: vel, restDelta: 0.5 });
  }, [x, reduceMotion]);
  // The vertical snap runs as a native transform animation, which the browser
  // plays off the main thread: the page re-rendering for the new card can no
  // longer make the slide stutter. `y` always holds the resting position; a
  // touch that interrupts the slide reads the live position back first.
  const feedColRef = useRef<HTMLDivElement>(null);
  // Set when the list changed around the card on screen: the column jumps to
  // the card's new slot instead of sliding there.
  const jumpRef = useRef(false);
  const settleY = useCallback((idx: number, vel = 0) => {
    yAnimRef.current?.stop();
    const el = feedColRef.current;
    const from = y.get();
    const to = -idx * vpRef.current.h;
    y.set(to);
    const dist = Math.abs(to - from);
    if (jumpRef.current) {
      jumpRef.current = false;
      if (el) el.style.transform = `translateY(${to}px)`;
      return;
    }
    if (!el || reduceMotion || dist < 1 || typeof el.animate !== 'function') return;
    // A faster flick finishes sooner; a slow release eases the whole way.
    const duration = Math.round(Math.max(200, Math.min(340, 340 - Math.abs(vel) * 0.05)));
    const anim = el.animate(
      [{ transform: `translate3d(0, ${from}px, 0)` }, { transform: `translate3d(0, ${to}px, 0)` }],
      { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    const handle = {
      stop() {
        if (anim.playState === 'finished' || anim.playState === 'idle') return;
        const live = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
        // Pin the live position inline before cancelling, so there is never
        // a frame at the resting position in between.
        el.style.transform = `translateY(${live}px)`;
        anim.cancel();
        y.set(live);
      },
    };
    yAnimRef.current = handle;
  }, [y, reduceMotion]);

  // Measure the viewport; reposition instantly on resize/rotation.
  // `loading` MUST be a dependency: while the splash is up the pager div
  // doesn't exist, so a mount-only effect would never measure — leaving the
  // pager parked at x=0 (the Messages panel) instead of the feed.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      setVp(prev => (prev.w === w && prev.h === h ? prev : { w, h }));
      x.set(-pageRef.current * w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, loading]);

  // Snap to the current page/index whenever they change (gesture releases,
  // header buttons, tab resets) — the spring carries the release velocity.
  useEffect(() => {
    if (!vp.w) return;
    settleX(page, flingRef.current.vx);
    flingRef.current.vx = 0;
  }, [page, vp.w, settleX]);
  useLayoutEffect(() => {
    if (!vp.h) return;
    settleY(activeIndex, flingRef.current.vy);
    flingRef.current.vy = 0;
  }, [activeIndex, vp.h, settleY]);

  const goToPage = useCallback((p: number) => {
    setSideMounted(true);
    setPage(prev => {
      if (prev === p) settleX(p);
      return p;
    });
  }, [settleX]);

  // Tapping the Home tab while already on home always lands on the feed —
  // never leaves you parked on the Messages/Studio panel.
  useEffect(() => {
    const onHomeTab = () => goToPage(PAGE_FEED);
    window.addEventListener('bwm:home-feed', onHomeTab);
    return () => window.removeEventListener('bwm:home-feed', onHomeTab);
  }, [goToPage]);

  // One gesture controller for both axes. touch-action CSS does the native
  // arbitration (feed panel: none; side panels keep their own vertical
  // scroll), so no preventDefault is ever needed.
  const gestureRef = useRef<{
    id: number; startX: number; startY: number; baseX: number; baseY: number;
    axis: 'x' | 'y' | 'skip' | null; exemptX: boolean;
    lastX: number; lastY: number; lastT: number; vx: number; vy: number;
  } | null>(null);

  function onTouchStart(e: React.TouchEvent) {
    if (!sideMounted) setSideMounted(true);
    if (e.touches.length !== 1) { gestureRef.current = null; return; }
    const t = e.touches[0];
    xAnimRef.current?.stop();
    yAnimRef.current?.stop();
    gestureRef.current = {
      id: t.identifier, startX: t.clientX, startY: t.clientY,
      baseX: x.get(), baseY: y.get(), axis: null,
      // Regions with their own horizontal scroll (the posters) keep it.
      exemptX: !!(e.target as HTMLElement).closest('[data-pager-exempt-x]'),
      lastX: t.clientX, lastY: t.clientY, lastT: e.timeStamp, vx: 0, vy: 0,
    };
  }

  function onTouchMove(e: React.TouchEvent) {
    const g = gestureRef.current;
    if (!g || !vpRef.current.w) return;
    const t = Array.from(e.touches).find(tt => tt.identifier === g.id) || e.touches[0];
    const dx = t.clientX - g.startX;
    const dy = t.clientY - g.startY;
    if (!g.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.2) g.axis = g.exemptX ? 'skip' : 'x';
      else if (pageRef.current === PAGE_FEED && itemsLenRef.current > 0) g.axis = 'y';
      else g.axis = 'skip'; // vertical motion on a side panel = its own scroll
    }
    const dt = Math.max(1, e.timeStamp - g.lastT);
    g.vx = (t.clientX - g.lastX) / dt;
    g.vy = (t.clientY - g.lastY) / dt;
    g.lastX = t.clientX; g.lastY = t.clientY; g.lastT = e.timeStamp;

    if (g.axis === 'x') {
      const { w } = vpRef.current;
      const min = -(PAGE_STUDIO) * w, max = 0;
      const raw = g.baseX + dx;
      // 1:1 with the finger, hard stop at the ends: no stretch, no spring-back.
      x.set(Math.min(max, Math.max(min, raw)));
    } else if (g.axis === 'y') {
      const { h } = vpRef.current;
      const min = -(itemsLenRef.current - 1) * h, max = 0;
      const raw = g.baseY + dy;
      y.set(Math.min(max, Math.max(min, raw)));
    }
  }

  function onTouchEnd() {
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    const { w, h } = vpRef.current;
    if (g.axis === 'x' && w) {
      const offset = x.get() + page * w;
      let target = page;
      if ((offset < -w * 0.22 || g.vx < -0.5) && offset < -24) target = Math.min(PAGE_STUDIO, page + 1);
      else if ((offset > w * 0.22 || g.vx > 0.5) && offset > 24) target = Math.max(PAGE_MESSAGES, page - 1);
      flingRef.current.vx = g.vx * 1000;
      if (target !== page) setPage(target);
      else settleX(page, g.vx * 1000);
    } else if (g.axis === 'y' && h && items.length > 0) {
      const offset = y.get() + activeIndex * h;
      let target = activeIndex;
      if ((offset < -h * 0.16 || g.vy < -0.55) && offset < -28) target = Math.min(items.length - 1, activeIndex + 1);
      else if ((offset > h * 0.16 || g.vy > 0.55) && offset > 28) target = Math.max(0, activeIndex - 1);
      flingRef.current.vy = g.vy * 1000;
      // Pull-to-refresh: already on the first card, dragged well past the top
      if (target === activeIndex && activeIndex === 0 && offset > 56) triggerRefresh();
      // The next card's sound starts inside the swipe: a phone allows it there, not a moment later.
      if (soundOn && target !== activeIndex) { activeIdxRef.current = target; applyFeedSound(true, target, true); }
      if (target !== activeIndex) setActiveIndex(target);
      else settleY(activeIndex, g.vy * 1000);
    } else {
      // Tap (or exempt region): if a touch interrupted a snap mid-flight,
      // finish the trip — never leave the pager parked between screens.
      settleX(page);
      if (page === PAGE_FEED && items.length > 0) settleY(activeIndex);
    }
  }

  // Desktop/web: wheel steps one video at a time, same as TikTok web.
  const wheelRef = useRef({ acc: 0, lockUntil: 0 });
  function onFeedWheel(e: React.WheelEvent) {
    if (pageRef.current !== PAGE_FEED || itemsLenRef.current === 0) return;
    const wl = wheelRef.current;
    if (e.timeStamp < wl.lockUntil) return;
    wl.acc += e.deltaY;
    if (wl.acc > 90) {
      wl.acc = 0; wl.lockUntil = e.timeStamp + 550;
      setActiveIndex(i => Math.min(itemsLenRef.current - 1, i + 1));
    } else if (wl.acc < -90) {
      wl.acc = 0; wl.lockUntil = e.timeStamp + 550;
      setActiveIndex(i => Math.max(0, i - 1));
    }
  }

  // Sound. One preference for every feed (same localStorage key as Reels), and
  // autoplay always starts silent, so it is applied again whenever a card
  // starts. `silent` is the truth about the card on screen: sound is wanted but
  // the phone keeps it off until a tap.
  const [soundOn, setSoundOn] = useState(false);
  const [silent, setSilent] = useState(false);
  const soundRef = useRef(soundOn); soundRef.current = soundOn;
  // Told no: not asked again until the next tap or swipe, so it cannot flicker.
  const refused = useRef(new WeakSet<HTMLMediaElement>());
  useEffect(() => {
    try { setSoundOn(localStorage.getItem('bewithme_sound') === 'on'); } catch {}
  }, []);
  // A video that finishes loading after you've swiped past it must not start
  // playing off screen.
  const activeIdxRef = useRef(activeIndex); activeIdxRef.current = activeIndex;
  const applyFeedSound = useCallback((on: boolean, activeIdx: number, byHand = false) => {
    containerRef.current?.querySelectorAll('[data-feed-idx]').forEach((el) => {
      const mine = Number(el.getAttribute('data-feed-idx')) === activeIdx;
      const v = cardVideo(el);
      // Library-music reels: video stays muted forever, music carries the sound.
      const music = el.querySelector<HTMLAudioElement>('audio[data-feed-music]');
      const source = music ?? v;
      if (music && v) { v.muted = true; if (on && mine && v.paused) startCard(v); }
      if (!source) return;
      if (byHand) refused.current.delete(source);
      if (!on || !mine) {
        source.muted = true;
        if (music) music.pause();
      } else if (!refused.current.has(source)) {
        playAloud(source).then((ok) => {
          if (!ok) refused.current.add(source);
          if (activeIdxRef.current === activeIdx) setSilent(!ok);
        });
      } else setSilent(true);
    });
  }, []);
  /** A card started or its sound changed: stop it off screen, else give it the sound that was asked for. */
  function onCardMedia(index: number, e: any) {
    const v = cardVideo(e?.currentTarget ?? e?.target);
    if (!v) return;
    if (index !== activeIdxRef.current || pageRef.current !== PAGE_FEED) { if (!v.paused) v.pause(); return; }
    const music = containerRef.current?.querySelector<HTMLAudioElement>(`[data-feed-idx="${index}"] audio[data-feed-music]`);
    const source = music ?? v;
    if (soundRef.current && (source.muted || (music && source.paused))) applyFeedSound(true, index);
  }

  // Only the card on screen plays. A neighbour that was playing a moment ago
  // kept decoding video off screen, which cost frames and battery.
  useEffect(() => {
    containerRef.current?.querySelectorAll('[data-feed-idx]').forEach((el) => {
      const v = cardVideo(el);
      if (!v) return;
      if (Number(el.getAttribute('data-feed-idx')) !== activeIndex || page !== PAGE_FEED) { if (!v.paused) v.pause(); }
      else if (v.paused) startCard(v);
    });
  }, [activeIndex, settledIndex, page, items]);

  // Re-apply whenever the active card, the preference, or the horizontal page
  // changes — sliding to Messages/Studio silences the feed behind it.
  useEffect(() => {
    setSilent(false);
    const t = setTimeout(() => applyFeedSound(soundOn && page === PAGE_FEED, activeIndex), 250);
    return () => clearTimeout(t);
  }, [soundOn, activeIndex, page, items, applyFeedSound]);
  // Back from another app: the phone paused the card, and may want a tap before it gives sound again.
  useEffect(() => {
    const back = () => {
      if (document.hidden || pageRef.current !== PAGE_FEED) return;
      const v = cardVideo(containerRef.current?.querySelector(`[data-feed-idx="${activeIdxRef.current}"]`));
      if (soundRef.current) applyFeedSound(true, activeIdxRef.current);
      else if (v?.paused) startCard(v);
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [applyFeedSound]);
  function toggleFeedSound() {
    const next = !soundOn || silent;
    setSoundOn(next);
    setSilent(false);
    try { localStorage.setItem('bewithme_sound', next ? 'on' : 'off'); } catch {}
    // Apply inside the tap gesture — iOS only honors unmute from a user action.
    applyFeedSound(next, activeIndex, true);
  }
  /* ─── Loading ────────────────────────────────────────────────────────── */
  const wantedTab = useRef<FeedTab | null>(null);
  const loadFeed = useCallback(async () => {
    try {
      const next = await fetchFeed((late) => setFeed(late));
      setFailed(false);
      // Same list as before: leave the card on screen alone.
      setFeed((prev) => (sameIds(prev, next) ? prev : next));
      setLiveOnTop(showsRef.current?.live ?? []);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }, []);
  const loadShows = useCallback(async () => {
    try {
      const next = await fetchShows();
      setShows((prev) => (prev && sameIds(prev.live, next.live) && sameIds(prev.upcoming, next.upcoming) ? prev : next));
      return next;
    } catch {
      return null; // keep the last true answer
    }
  }, []);

  useEffect(() => {
    setMe(getStoredUser());
    setLiked({ ...myHearts() });
    const token = localStorage.getItem('token');
    if (cache && cache.token !== token) cache = null; // signed in or out since
    wantedTab.current = asTab(new URLSearchParams(window.location.search).get('tab'));
    if (cache) {
      setFeed(cache.feed);
      setShows(cache.shows);
      setLiveOnTop(cache.shows?.live ?? []);
      setTab(wantedTab.current ?? cache.tab);
    } else if (wantedTab.current) {
      setTab(wantedTab.current);
    }

    const open = (s: Shows | null) => {
      // Someone is live, or will be within a day: open on Live. Otherwise on people.
      const soon = s?.upcoming.some((u) => {
        const st = showState(u);
        return st !== 'missed' && st !== 'ended' && !isHouseAccount(u.creator.username) && Date.parse(u.scheduledFor!) - Date.now() < DAY;
      });
      setTab((t) => t ?? (s && (s.live.length > 0 || soon) ? 'live' : 'for_you'));
      if (s && !cache) setLiveOnTop((prev) => (prev.length ? prev : s.live));
    };
    loadShows().then(open);
    // A slow answer must not hold the whole app back.
    const cap = setTimeout(() => open(null), 3500);
    let tries = 0;
    let again: ReturnType<typeof setTimeout>;
    const first = async () => {
      if ((await loadFeed()) || tries >= 5) return;
      tries += 1;
      again = setTimeout(first, 8000);
    };
    first();
    return () => { clearTimeout(cap); clearTimeout(again); };
  }, [loadFeed, loadShows]);

  // Who is live, asked again every minute, and every 15 s around a start time.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const next = () => {
      const near = showsRef.current?.upcoming.some((u) => ['soon', 'starting'].includes(showState(u)) && Date.parse(u.scheduledFor!) - Date.now() < 5 * 60_000);
      t = setTimeout(async () => { if (!document.hidden) await loadShows(); next(); }, near ? 15_000 : 60_000);
    };
    next();
    const onVisible = () => { if (!document.hidden) loadShows(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [loadShows]);

  // A recording can be taken away while Home stays open. The list is short, so
  // one that has only been pushed off it by newer shows keeps its card.
  useEffect(() => {
    const check = async () => {
      const had = (feedRef.current ?? []).filter((i) => i.kind === 'waslive');
      if (document.hidden || !had.length) return;
      const listed = await fetchWasLive().catch(() => null);
      if (!listed) return;
      const unlisted = had.filter((i) => !listed.some((w) => w.id === i.id));
      const gone = new Set((await Promise.all(unlisted.map(async (i) => ((await recordingGone(i.id)) ? i.id : null)))).filter(Boolean));
      if (gone.size) setFeed((prev) => prev && prev.filter((i) => !gone.has(i.id)));
    };
    const t = setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, []);

  useEffect(() => {
    if (tab && feed) cache = { token: localStorage.getItem('token'), tab, feed, shows };
  }, [tab, feed, shows]);

  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  async function triggerRefresh() {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    haptic('light');
    await loadShows();
    if (!(await loadFeed()) && feed) setNote("Can't reach Be With Me. Try again.");
    refreshingRef.current = false;
    setRefreshing(false);
  }

  const openTab = useCallback((next: FeedTab) => {
    goToPage(PAGE_FEED);
    if (activeIdxRef.current !== 0) { jumpRef.current = true; setActiveIndex(0); setSettledIndex(0); }
    if (next === 'following') freezeFollowed();
    setLiveOnTop(showsRef.current?.live ?? []);
    setTab(next);
  }, [goToPage, freezeFollowed]);
  function pickTab(next: FeedTab) {
    if (next === tab) { setActiveIndex(0); return; }
    openTab(next);
    // The address keeps up, so coming back from a room or a clip lands here again.
    router.replace({ pathname: '/', query: { ...router.query, tab: next } }, undefined, { shallow: true, scroll: false });
  }
  // A link to /?tab=live while Home is already open.
  const urlTab = asTab(router.query.tab);
  useEffect(() => {
    if (urlTab && tabRef.current && urlTab !== tabRef.current) openTab(urlTab);
  }, [urlTab, openTab]);

  // The list changed around the card on screen (a slow recording arrived, a
  // room ended): stay on that card wherever it is now.
  const onScreen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const at = items.findIndex((i) => i.id === onScreen.current);
    if (at >= 0 && at !== activeIdxRef.current) { jumpRef.current = true; setActiveIndex(at); setSettledIndex(at); }
    else if (at < 0 && activeIdxRef.current >= items.length) setActiveIndex(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);
  const activeItem = items[activeIndex] as FeedItem | undefined;
  useEffect(() => { onScreen.current = activeItem?.id ?? null; }, [activeItem?.id]);
  useEffect(() => {
    if (activeItem?.id !== TOUR_ID) return;
    const t = setTimeout(tourWatched, 3000);
    return () => clearTimeout(t);
  }, [activeItem?.id]);

  // Arrow keys step through the feed, for anyone without a touch screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (pageRef.current !== PAGE_FEED || !itemsLenRef.current || document.querySelector('[role="dialog"]')) return;
      if ((e.target as HTMLElement).closest?.('input,textarea,select')) return;
      e.preventDefault();
      setActiveIndex((i) => Math.min(itemsLenRef.current - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ─── Watch time, for the ranking ────────────────────────────────────── */
  const watchStartRef = useRef(Date.now());
  const trackedRef = useRef(new Set<string>());
  useEffect(() => {
    watchStartRef.current = Date.now();
    const item = activeItem;
    return () => {
      const watchTimeMs = Date.now() - watchStartRef.current;
      const contentType = item && EVENT_TYPE[item.kind];
      if (!item || !contentType || watchTimeMs < 1000) return;
      if (!localStorage.getItem('token')) return;
      // Once per card per visit.
      if (trackedRef.current.has(item.id)) return;
      trackedRef.current.add(item.id);
      apiFetch('/api/feed/event', {
        method: 'POST',
        body: JSON.stringify({ contentId: item.id, contentType, creatorId: item.creatorId, event: watchTimeMs < 2000 ? 'skip' : 'view', watchTimeMs }),
      }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem?.id]);

  /* ─── The next show ──────────────────────────────────────────────────── */
  // Real people's shows first; one that did not start goes last.
  const booked = useMemo(() => {
    const list = (shows?.upcoming ?? []).filter((s) => s.scheduledFor && !blocked.has(s.creator.creatorId));
    const rank = (s: Show) => (showState(s) === 'missed' ? 2 : isHouseAccount(s.creator.username) ? 1 : 0);
    return [...list].sort((a, b) => rank(a) - rank(b));
  }, [shows, blocked]);
  const next = booked.find((s) => showState(s) !== 'missed') ?? null;

  // Once per visit, on the second card. Gone when closed or swiped past.
  const [strip, setStrip] = useState<'off' | 'ready' | 'shown'>('off');
  useEffect(() => { try { setStrip(sessionStorage.getItem(STRIP_KEY) ? 'off' : 'ready'); } catch {} }, []);
  const stripIndex = tab === 'for_you' ? Math.max(1, items.findIndex((i) => i.kind !== 'live')) : -1;
  useEffect(() => {
    if (strip === 'ready' && next && settledIndex === stripIndex) {
      try { sessionStorage.setItem(STRIP_KEY, '1'); } catch {}
      setStrip('shown');
    } else if (strip === 'shown' && settledIndex !== stripIndex) setStrip('off');
  }, [settledIndex, stripIndex, strip, next]);

  /* ─── Sheets, one at a time ──────────────────────────────────────────── */
  const [sheet, setSheet] = useState<{ kind: 'more' | 'report' | 'comments' | 'gift'; item: FeedItem } | null>(null);
  const [added, setAdded] = useState<Record<string, number>>({}); // comments written here
  const show = (kind: 'more' | 'report' | 'comments' | 'gift') => (item: FeedItem) => setSheet({ kind, item });
  const close = () => setSheet(null);
  // The sheet keeps its words while it slides away.
  const lastSheet = useRef<FeedItem | null>(null);
  if (sheet) lastSheet.current = sheet.item;
  const sheetItem = lastSheet.current;
  const closeStrip = useCallback(() => setStrip('off'), []);

  /** The sheet names every price and asks again: this tap never charges. */
  function gift(item: FeedItem) {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    haptic('light');
    setSheet({ kind: 'gift', item });
  }

  async function share(item: FeedItem) {
    if (item.kind === 'clip') apiFetch(`/api/reels/${item.id}/share`, { method: 'POST' }).catch(() => {});
    const path = item.kind === 'clip' ? `reels/${item.id}` : item.kind === 'waslive' ? `replay/${item.id}` : item.kind === 'live' ? `stream/${item.id}` : `profile/${item.username}`;
    if (await shareLink(item.text || `${item.displayName} on Be With Me`, `${SITE_URL}/${path}`)) setNote('Link copied');
  }
  // The cards are memoised; this keeps what they call current without redrawing them.
  const act = useRef<CardActions>(null!);
  act.current = {
    like: toggleLike,
    follow: toggleFollow,
    share,
    more: show('more'),
    comments: (item) => (item.kind === 'photo' ? router.push(`/profile/${item.username}`) : show('comments')(item)),
    join: (item) => { haptic('light'); router.push(`/stream/${item.id}`); },
    full: (item) => router.push(`/replay/${item.id}`),
    sound: toggleFeedSound,
    gift,
    wake: (index) => {
      const v = cardVideo(containerRef.current?.querySelector(`[data-feed-idx="${index}"]`));
      if (!v?.paused) return;
      if (soundOn) applyFeedSound(true, index, true);
      if (v.paused) startCard(v);
    },
    playing: onCardMedia,
    ready: (index, e) => {
      const v = e.currentTarget as HTMLVideoElement;
      if (index === activeIdxRef.current && pageRef.current === PAGE_FEED && v.paused) startCard(v);
    },
  };

  const [scrolled, setScrolled] = useState(false);
  const onScrolled = useCallback((yes: boolean) => setScrolled(yes), []);

  /* ─── First load: the name, still ────────────────────────────────────── */
  if (loading) {
    return (
      <>
        <SeoHead path="/" />
        <main className="fixed inset-0 flex items-center justify-center bg-ground">
          <div className="t-h1 text-primary">Be With Me</div>
          <h1 className="sr-only">{HOME_H1}</h1>
          <HomeSeoIntro />
        </main>
      </>
    );
  }

  const people = suggestions(posters, blocked);
  const newHere = newcomers.filter((p) => !blocked.has(p.creatorId));
  const recording = (feed ?? []).find((i) => i.kind === 'waslive' && !blocked.has(i.creatorId));
  const solid = scrolled || (items.length === 0 && tab !== 'live');
  // The next show's poster is under the tabs, in its host's color.
  const poster = tab === 'live' && !shows?.live.length;

  return (
    <>
      <SeoHead path="/" />
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
      </Head>

      {/* The pager root. No native scroll here, so iOS has nothing to rubber-band. */}
      <div
        ref={rootRef}
        className="fixed inset-0 overflow-hidden bg-ground"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <motion.div style={{ x }} className="flex h-full will-change-transform">

          {/* Page 0: Messages, a swipe to the right */}
          <div className="relative h-full w-screen flex-shrink-0 overflow-hidden bg-ground" {...away(page !== PAGE_MESSAGES)}>
            {sideMounted && (
              <div className="scrollbar-hide absolute inset-0 overflow-y-auto overscroll-contain" style={{ touchAction: 'pan-y' }}>
                <MessagesInboxPanel embedded onBack={() => goToPage(PAGE_FEED)} />
              </div>
            )}
          </div>

          {/* Page 1: Home */}
          <main
            ref={containerRef}
            className="relative h-full w-screen flex-shrink-0 overflow-hidden bg-ground"
            style={{ touchAction: 'none' }}
            onWheel={onFeedWheel}
            {...away(page !== PAGE_FEED)}
          >
            <h1 className="sr-only">{HOME_H1}</h1>
            <HomeSeoIntro />
            {items.length > 0 ? (
              <motion.div ref={feedColRef} style={{ y }} className="absolute inset-x-0 top-0 will-change-transform">
                {items.map((item, index) => (
                  <div
                    key={item.id}
                    data-feed-idx={index}
                    data-live-card={(item.kind === 'live' && index === activeIndex) || undefined} // the birthday question waits for it
                    // Its own frame: the Stage inside positions itself against this card.
                    className="relative h-[100dvh] w-full"
                    style={{ transform: 'translateZ(0)', ...(vp.h ? { height: vp.h } : {}) }}
                    {...away(index !== activeIndex)}
                  >
                    {/* Only cards around the one on screen are built; the rest are
                        empty slots that keep the column's height. */}
                    {(Math.abs(index - settledIndex) <= 2 || Math.abs(index - activeIndex) <= 1) && (
                      <FeedCard
                        item={item}
                        index={index}
                        active={index === activeIndex}
                        near={Math.abs(index - settledIndex) <= 1 || index === activeIndex}
                        soundOn={soundOn}
                        silent={silent && index === activeIndex}
                        liked={liked[item.id] ?? !!item.liked}
                        following={!!followed[item.creatorId]}
                        own={!!me && me.id === item.userId}
                        extraComments={added[item.id] || 0}
                        act={act}
                        next={item.kind === 'live' ? next : null}
                        strip={strip !== 'off' && index === stripIndex ? next : null}
                        onCloseStrip={closeStrip}
                      />
                    )}
                  </div>
                ))}
              </motion.div>
            ) : tab === 'live' && shows ? (
              <LiveTab
                shows={next ? booked : []}
                wasLive={recording?.wasLive ?? null}
                sound={recording && <SoundButton on={soundOn && !silent} onClick={toggleFeedSound} />}
                hearts={recording && <CardHearts item={recording} liked={liked[recording.id] ?? !!recording.liked} own={!!me && me.id === recording.userId} act={act} />}
                onMedia={(e) => onCardMedia(0, e)}
                tiles={(feed ?? []).filter((i) => i.kind !== 'photo' && !blocked.has(i.creatorId) && (next || i !== recording)).map(tileOf)}
                creator={me?.role === 'CREATOR' || me?.role === 'ADMIN'}
                active={page === PAGE_FEED}
                onScrolled={onScrolled}
                onNote={setNote}
              />
            ) : (
              <div className="absolute inset-0 overflow-y-auto overscroll-contain" style={{ touchAction: 'pan-y', paddingBottom: 'calc(var(--tabbar-h) + 20px)' }}>
                <div className="mx-auto max-w-[430px] px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 58px)' }}>
                  {failed && !feed ? (
                    <EmptyLine title="Can't reach Be With Me." detail="Check your connection." action={{ label: refreshing ? 'Trying' : 'Try again', onClick: triggerRefresh }} />
                  ) : tab === 'following' ? (
                    <>
                      <EmptyLine title="Follow a few people" detail="Their clips and shows come here." className="!pb-3" />
                      {!me && <Row title="Sign in" detail="To follow people and get told when they start" href="/auth/login" />}
                      <NewHere people={newHere} followed={followed} onToggle={(id) => { haptic('light'); toggleFollow(id); }} />
                      {people.filter((p) => !newHere.some((n) => n.creatorId === p.creatorId)).map((p) => {
                        const on = !!followed[p.creatorId];
                        return (
                          <Row
                            key={p.creatorId}
                            leading={<button type="button" onClick={() => router.push(`/profile/${p.username}`)} aria-label={`${p.displayName}'s profile`} className="active:opacity-60"><Face hueKey={p.username} name={p.displayName} src={p.avatarUrl} /></button>}
                            title={p.displayName}
                            detail={`@${p.username}`}
                            trailing={
                              <button type="button" onClick={() => { haptic('light'); toggleFollow(p.creatorId); }} aria-pressed={on} aria-label={on ? `Following ${p.displayName}` : `Follow ${p.displayName}`} className={`q-btn q-btn-sm q-btn-quiet flex-none ${on ? '!text-secondary' : ''}`}>
                                {on ? 'Following' : 'Follow'}
                              </button>
                            }
                          />
                        );
                      })}
                      {people.some((p) => followed[p.creatorId]) && (
                        <button type="button" onClick={freezeFollowed} className="q-btn q-btn-lg q-btn-gold mt-5 w-full">Show what they made</button>
                      )}
                    </>
                  ) : (
                    <EmptyLine title="Nothing to watch yet" detail="New clips and shows come here." action={{ label: 'Find people', href: '/search' }} />
                  )}
                </div>
              </div>
            )}

            {refreshing && items.length > 0 && (
              <p role="status" className="pointer-events-none absolute inset-x-0 z-40 text-center text-body font-semibold text-[#fff]" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 72px)' }}>Refreshing</p>
            )}

            {/* The top row, at one height in every state. */}
            <div className={`absolute inset-x-0 top-0 z-50 ${solid ? 'bg-ground' : 'pointer-events-none'}`}>
              <div role="tablist" aria-label="Home" className="pointer-events-auto mx-auto flex h-[58px] max-w-[430px] items-start px-1.5 pt-[7px]" style={{ marginTop: 'env(safe-area-inset-top, 0px)' }}>
                <TopTab on={tab === 'for_you'} onClick={() => pickTab('for_you')} label="For you" onColor={poster} />
                <TopTab on={tab === 'following'} onClick={() => pickTab('following')} label="Following" onColor={poster} />
                <TopTab on={tab === 'live'} onClick={() => pickTab('live')} label="Live" onColor={poster} live={!!shows?.live.length} when={next?.scheduledFor} right />
              </div>
            </div>
          </main>

          {/* Page 2: Create, a swipe to the left */}
          <div className="relative h-full w-screen flex-shrink-0 overflow-hidden bg-ground" {...away(page !== PAGE_STUDIO)}>
            {sideMounted && <StudioHub onClose={() => goToPage(PAGE_FEED)} />}
          </div>
        </motion.div>
      </div>

      {/* The tab bar is drawn once, in _app. */}

      {sheetItem && (
        <>
          <ClipMoreSheet
            open={sheet?.kind === 'more'}
            onClose={close}
            name={sheetItem.displayName}
            username={sheetItem.username}
            title={sheetItem.kind === 'waslive' || sheetItem.kind === 'live' ? sheetItem.text : null}
            caption={sheetItem.kind === 'clip' || sheetItem.kind === 'photo' ? sheetItem.text : sheetItem.wasLive ? wasLiveLabel(sheetItem.wasLive.endedAt) : null}
            hashtags={sheetItem.hashtags}
            music={sheetItem.musicTitle}
            onGift={giftable(sheetItem, sheetItem.userId === me?.id) ? () => gift(sheetItem) : undefined}
            onShare={sheetItem.kind === 'clip' && sheetItem.userId !== me?.id || sheetItem.kind === 'live' ? () => share(sheetItem) : undefined}
            onReport={() => setSheet({ kind: 'report', item: sheetItem })}
          />
          <ReportSheet
            open={sheet?.kind === 'report'}
            onClose={close}
            targetCreatorId={sheetItem.creatorId}
            targetStreamId={sheetItem.kind === 'live' || sheetItem.kind === 'waslive' ? sheetItem.id : undefined}
            targetReelId={sheetItem.kind === 'clip' ? sheetItem.id : undefined}
            targetName={sheetItem.username}
            onBlocked={({ creatorId }) => { if (creatorId) { setBlocked((b) => new Set(b).add(creatorId)); setActiveIndex(0); } }}
          />
          {sheetItem.kind === 'clip' && (
            <ReelComments
              open={sheet?.kind === 'comments'}
              reelId={sheetItem.id}
              onClose={close}
              onAdded={() => setAdded((a) => ({ ...a, [sheetItem.id]: (a[sheetItem.id] || 0) + 1 }))}
            />
          )}
          {giftable(sheetItem, sheetItem.userId === me?.id) && (
            <OffStageGiftSheet
              open={sheet?.kind === 'gift'}
              onClose={close}
              creatorId={sheetItem.creatorId}
              creatorUserId={sheetItem.userId!}
              creatorName={sheetItem.displayName} creatorUsername={sheetItem.username}
              creatorAvatarUrl={sheetItem.avatarUrl}
              surface={sheetItem.kind === 'clip' ? 'reel' : 'replay'}
              postId={sheetItem.kind === 'clip' ? sheetItem.id : undefined}
              isLive={sheetItem.kind === 'live'}
              liveStreamId={sheetItem.id}
            />
          )}
        </>
      )}
      <Note>{note}</Note>
    </>
  );
}

/** Off screen: out of reach for the keyboard and for screen readers. */
const away = (yes: boolean) => (yes ? ({ inert: '', 'aria-hidden': true } as Record<string, unknown>) : {});

const tileOf = (i: FeedItem): Tile => ({
  id: i.id,
  href: i.kind === 'waslive' ? `/replay/${i.id}` : `/reels/${i.id}`,
  name: i.displayName,
  still: i.still,
  label: i.wasLive ? wasLiveLabel(i.wasLive.endedAt) : undefined,
});

/** People to follow: whoever posted lately, our own channels only when there is nobody else. */
function suggestions(posters: Newcomer[], blocked: Set<string>) {
  const all = posters.filter((i) => !blocked.has(i.creatorId));
  const real = all.filter((i) => !isHouseAccount(i.username));
  return (real.length ? real : all).slice(0, 8);
}

function TopTab({ label, on, onClick, right, live, when, onColor }: {
  label: string; on: boolean; onClick: () => void; right?: boolean;
  /** Someone is live: a red dot. */
  live?: boolean;
  /** Otherwise the next start, as a second line. */
  when?: string | null;
  /** Over a poster's flat color, where gray cannot be read: full white, and a line under the one you are on. */
  onColor?: boolean;
}) {
  const t = !live && when ? formatShow(when) : null;
  const day = t && when ? (t.distance === 'today' ? 'Today' : new Date(when).toLocaleDateString(undefined, { weekday: 'short' })) : '';
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      aria-label={live ? `${label}, someone is live now` : t ? `${label}, next show ${t.spokenDay} at ${t.time}` : undefined}
      onClick={onClick}
      className={`no-select relative h-11 px-2.5 text-[17px] leading-[22px] active:opacity-60 ${right ? 'ml-auto text-right' : ''} ${on ? 'font-bold text-[#fff]' : `font-semibold ${onColor ? 'text-[#fff]' : 'text-[rgb(255_255_255/.72)]'}`}`}
    >
      {live && <span aria-hidden className="mr-[7px] inline-block h-2 w-2 rounded-full align-[1px]" style={{ background: 'var(--live-dot)' }} />}
      <span className={onColor && on ? 'border-b-2 border-[#fff] pb-px' : ''}>{label}</span>
      {t && <span aria-hidden className={`absolute right-2.5 top-[35px] whitespace-nowrap text-[13px] font-medium leading-4 ${onColor ? 'text-[#fff]' : 'text-[rgb(255_255_255/.72)]'}`}>{day} {t.time}</span>}
    </button>
  );
}

/** A photo has no gift button, and nobody sends a gift to themselves. */
const giftable = (i: FeedItem, own: boolean) => i.kind !== 'photo' && !!i.userId && !own;
/** Hearts now: what the server counted, with the viewer's own put in or taken out since. */
const heartsOf = (i: FeedItem, liked: boolean) => Math.max(0, i.likes - (i.liked ? 1 : 0)) + (liked ? 1 : 0);

function CardHearts({ item, liked, own, act }: { item: FeedItem; liked: boolean; own: boolean; act: { current: CardActions } }) {
  return (
    <>
      <HeartButton liked={liked} n={heartsOf(item, liked)} onClick={() => { haptic('light'); act.current.like(item); }} />
      <GiftButton name={firstName(item.displayName)} n={item.gifts} onClick={giftable(item, own) ? () => act.current.gift(item) : undefined} />
    </>
  );
}

interface CardActions {
  gift: (item: FeedItem) => void;
  /** A tap on the picture starts a video the phone would not start by itself (low power mode). */
  wake: (index: number) => void;
  like: (item: FeedItem, only?: 'like') => void;
  follow: (creatorId: string) => void;
  share: (item: FeedItem) => void;
  more: (item: FeedItem) => void;
  comments: (item: FeedItem) => void;
  join: (item: FeedItem) => void;
  full: (item: FeedItem) => void;
  sound: () => void;
  playing: (index: number, e: any) => void;
  ready: (index: number, e: any) => void;
}

interface FeedCardProps {
  item: FeedItem;
  index: number;
  active: boolean;
  /** Close enough to load its video. */
  near: boolean;
  soundOn: boolean;
  /** Sound is wanted, but the phone keeps this card silent until a tap. */
  silent: boolean;
  liked: boolean;
  following: boolean;
  own: boolean;
  extraComments: number;
  act: { current: CardActions };
  next: Show | null;
  strip: Show | null;
  onCloseStrip: () => void;
}

/** One card: the picture on top, one strip of words and actions beneath it. */
const FeedCard = memo(function FeedCard({ item, index, active, near, soundOn, silent, liked, following, own, extraComments, act, next, strip, onCloseStrip }: FeedCardProps) {
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  // A sideways clip or photo is shown whole on the ground colour, never cropped
  // or blurred. Shows fill the frame: they go out 1280x720 with the person in the middle.
  const show = item.kind === 'live' || item.kind === 'waslive';
  const [wide, setWide] = useState(item.kind === 'photo');
  const [stillGone, setStillGone] = useState(!item.still);
  // A photo close to the frame's own shape fills it; squarer ones are kept whole.
  const measure = (w: number, h: number) => { if (w && h && !show) setWide(item.kind === 'photo' ? w / h > 0.7 : w > h); };
  const playable = !!(item.playbackId || item.videoUrl);
  const fit = wide ? 'object-contain' : 'object-cover';

  // A video that has not started after 8 s (a room that is not sending yet, a
  // clip still being processed) stops trying: its picture stays.
  useEffect(() => {
    if (!active || !playable || playing || failed) return;
    const t = setTimeout(() => setFailed(true), 8000);
    return () => clearTimeout(t);
  }, [active, playable, playing, failed]);

  const lastTap = useRef(0);
  const onTap = () => {
    if (item.kind === 'live') { act.current.join(item); return; }
    act.current.wake(index);
    const now = Date.now();
    if (now - lastTap.current < 300) { lastTap.current = 0; act.current.like(item, 'like'); }
    else lastTap.current = now;
  };
  const onPlaying = (e: any) => {
    setPlaying(true);
    const host = e?.currentTarget ?? e?.target;
    const v = cardVideo(host);
    if (v) measure(v.videoWidth, v.videoHeight);
    act.current.playing(index, e);
  };

  const media = (
    <div className="absolute inset-0" onClick={onTap}>
      {!stillGone && item.still && !(playing && wide) && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.still}
          alt={item.kind === 'photo' ? item.text || `Photo by ${item.displayName}` : ''}
          draggable={false}
          onLoad={(e) => measure(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
          onError={() => setStillGone(true)}
          className={`absolute inset-0 h-full w-full ${fit}`}
        />
      )}
      {near && !failed && (item.playbackId ? (
        <MuxPlayer
          playbackId={item.playbackId}
          {...(item.kind === 'live' ? { streamType: 'live' as const, targetLiveWindow: 6 } : { streamType: 'on-demand' as const, minResolution: '720p' as const, loop: true, ...(item.wasLive ? { startTime: previewStart(item.wasLive.seconds), onTimeUpdate: skipOpening(previewStart(item.wasLive.seconds)) } : {}) })}
          autoPlay={active ? 'muted' : false}
          playsInline
          onPlaying={onPlaying}
          onVolumeChange={(e: any) => act.current.playing(index, e)}
          onError={() => setFailed(true)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', '--media-object-fit': wide ? 'contain' : 'cover', '--controls': 'none', '--media-background-color': 'transparent', pointerEvents: 'none' } as any}
        />
      ) : item.videoUrl ? (
        <video
          src={item.videoUrl}
          poster={item.still || undefined}
          preload="auto"
          autoPlay={active}
          muted={!!item.musicUrl || !(soundOn && active)}
          playsInline
          loop
          onCanPlay={(e) => act.current.ready(index, e)}
          onPlaying={onPlaying}
          onVolumeChange={(e: any) => act.current.playing(index, e)}
          onError={() => setFailed(true)}
          className={`pointer-events-none absolute inset-0 h-full w-full ${fit}`}
        />
      ) : null)}
      {/* Library music in place of the clip's own sound */}
      {item.musicUrl && near && <audio data-feed-music src={item.musicUrl} loop preload="none" muted />}
      <div className="scrim-top" />
    </div>
  );

  const canHear = playable && !failed;
  const sound = canHear ? <SoundButton on={soundOn && !silent} quiet={wide} onClick={() => act.current.sound()} /> : null;

  if (item.kind === 'live' && item.show) {
    return (
      <LivePreview
        show={item.show}
        active={active}
        media={media}
        blank={stillGone && (failed || !playable)}
        sound={sound}
        hearts={<CardHearts item={item} liked={liked} own={own} act={act} />}
        next={next}
        onJoin={() => act.current.join(item)}
        onMore={() => act.current.more(item)}
      />
    );
  }

  const w = item.wasLive;
  const broken = item.kind !== 'photo' && !w && (failed || !playable);
  return (
    <Stage
      mode="watch"
      hue={personHue(item.username)}
      tabBar
      contain={wide}
      media={media}
      bottomScrim={broken}
      onPicture={
        <div className="flex flex-col gap-3">
          <div className="flex items-end gap-3">
            {w && (
              <div className="flex flex-col items-start gap-2">
                <span className={`rounded-[7px] ${wide ? 'bg-ink-800' : 'bg-[rgb(7_6_14/.58)]'} px-2 text-[13px] font-bold leading-[22px] text-[#fff]`}>{wasLiveLabel(w.endedAt)}</span>
                <button type="button" onClick={() => act.current.full(item)} className={`q-btn ${wide ? 'q-btn-quiet' : 'q-btn-video'}`}>Watch full</button>
              </div>
            )}
            {broken && <p role="status" className="min-w-0 flex-1 text-body text-[#fff]">This video can&apos;t play right now</p>}
            {sound}
          </div>
          {strip && <NextShowStrip show={strip} onClose={onCloseStrip} />}
        </div>
      }
      apron={
        <ClipApron
          name={item.displayName}
          username={item.username}
          avatarUrl={item.avatarUrl}
          line={w ? `${w.title}, ${lengthLabel(w.seconds)}` : item.text}
          following={following}
          onFollow={own ? undefined : () => act.current.follow(item.creatorId)}
          liked={liked}
          likes={heartsOf(item, liked)}
          onLike={() => act.current.like(item)}
          gifts={item.gifts}
          onGift={giftable(item, own) ? () => act.current.gift(item) : undefined}
          comments={item.comments + extraComments}
          onComment={w ? undefined : () => act.current.comments(item)}
          onShare={item.kind === 'clip' && !own ? undefined : () => act.current.share(item)}
          onMore={() => act.current.more(item)}
        />
      }
    />
  );
});
