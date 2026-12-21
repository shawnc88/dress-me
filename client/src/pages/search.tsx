import Head from 'next/head';
import Link from 'next/link';
import { useState, useEffect, useCallback, useRef } from 'react';
import { Layout } from '@/components/layout/Layout';
import { Search, TrendingUp, Hash, Play, Plus, Radio } from 'lucide-react';
import { RingAvatar } from '@/components/ui/RingAvatar';
import { fetchWithTimeout } from '@/utils/api';
import { CATEGORIES } from '@/lib/categories';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface SearchUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
  role?: string;
  creatorId?: string | null;
  category?: string | null;
  followerCount?: number;
  liveStreamId?: string | null;
}

interface SearchReel {
  id: string;
  thumbnailUrl?: string;
  muxPlaybackId?: string;
  videoUrl?: string | null;
  caption?: string;
  viewsCount: number;
  likesCount: number;
  creator?: { username?: string; displayName?: string } | null;
}

/** One square of the grid: a live room or a video. */
interface Tile {
  key: string;
  href: string;
  image: string | null;
  /** A moving preview, used on the tall tiles only. */
  motion: string | null;
  videoUrl: string | null;
  live: boolean;
  house: boolean;
  label: string;
  count: number;
}

interface SearchTag {
  tag: string;
  count: number;
}

interface ExploreStream {
  id: string;
  title: string;
  status: 'LIVE' | 'SCHEDULED';
  category?: string | null;
  scheduledFor?: string | null;
  viewerCount: number;
  thumbnailUrl?: string | null;
  muxPlaybackId?: string | null;
  creator: { username?: string; displayName?: string; avatarUrl?: string | null };
}

interface FeaturedCreator {
  creatorId: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  category?: string | null;
  isLive: boolean;
  liveStreamId?: string | null;
  viewerCount: number;
}

export default function SearchRoute() {
  // Read initial query from URL (e.g., /search?q=%23fashion)
  const [query, setQuery] = useState('');
  const queryRef = useRef('');
  queryRef.current = query;
  // Read ?q= after mount: reading it during render made the server and the
  // browser draw different pages.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) setQuery(q);
  }, []);
  const [followed, setFollowed] = useState<Set<string>>(new Set());
  const [myId, setMyId] = useState<string | null>(null);
  useEffect(() => {
    try { setMyId(JSON.parse(localStorage.getItem('user') || 'null')?.id || null); } catch {}
  }, []);
  const [users, setUsers] = useState<SearchUser[]>([]);
  const [reels, setReels] = useState<SearchReel[]>([]);
  const [tags, setTags] = useState<SearchTag[]>([]);
  const [streams, setStreams] = useState<ExploreStream[]>([]);
  const [featured, setFeatured] = useState<FeaturedCreator[]>([]);
  const [activeCategories, setActiveCategories] = useState<string[] | null>(null);
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const search = useCallback(async (q: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchWithTimeout(`${API_URL}/api/search?q=${encodeURIComponent(q)}`);
      if (!res.ok) { setError('Search failed'); return; }
      const data = await res.json();
      if (queryRef.current !== q) return;
      setUsers(data.users || []);
      // With no search typed, the grid belongs to the browse request, which
      // may already have answered; this one only fills an empty grid.
      if (q) setReels(data.reels || []);
      else setReels((prev) => (prev.length ? prev : data.reels || []));
      setTags(data.tags || []);
    } catch {
      setError('Search failed. Check your connection.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Explore mode (no query): mixed live + reels grid, filterable by category
  const explore = useCallback(async (cat: string) => {
    try {
      const res = await fetchWithTimeout(
        `${API_URL}/api/search/explore${cat ? `?category=${encodeURIComponent(cat)}` : ''}`,
      );
      if (!res.ok) return;
      const data = await res.json();
      // Typed a search while this was loading: the search results stay.
      if (queryRef.current) return;
      setStreams(data.streams || []);
      setFeatured(data.featured || []);
      // Hide chips with nothing behind them — emptiness teaches "dead app"
      if (Array.isArray(data.activeCategories)) setActiveCategories(data.activeCategories);
      // Explore's reel ranking replaces the plain-trending reels in this mode
      if (Array.isArray(data.reels)) setReels(data.reels);
    } catch {}
  }, []);

  // Load trending on mount
  useEffect(() => { search(''); }, [search]);

  // Debounced search; explore grid refreshes whenever query clears or the
  // category chip changes
  useEffect(() => {
    if (!query) {
      explore(category);
      return;
    }
    setStreams([]);
    const timer = setTimeout(() => search(query), 300);
    return () => clearTimeout(timer);
  }, [query, category, search, explore]);

  // Which creators this viewer already follows (signed-in only).
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;
    fetchWithTimeout(`${API_URL}/api/feed/following`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (Array.isArray(d?.following)) setFollowed(new Set<string>(d.following)); })
      .catch(() => {});
  }, []);

  function toggleFollow(creatorId: string) {
    const token = localStorage.getItem('token');
    if (!token) { window.location.href = '/auth/login'; return; }
    const flip = () => setFollowed((prev) => {
      const next = new Set(prev);
      if (next.has(creatorId)) next.delete(creatorId); else next.add(creatorId);
      return next;
    });
    flip();
    fetch(`${API_URL}/api/feed/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ creatorId }),
    })
      .then((r) => { if (!r.ok) throw new Error('follow'); })
      .catch(flip);
  }

  const isEmpty =
    !loading && !!query && users.length === 0 && reels.length === 0 && tags.length === 0;

  // The row of people: hand-picked creators first when browsing, then the rest.
  const people: SearchUser[] = [];
  const seenPeople = new Set<string>();
  if (!query) {
    for (const f of featured) {
      if (seenPeople.has(f.username)) continue;
      seenPeople.add(f.username);
      people.push({
        id: `featured:${f.creatorId}`,
        username: f.username,
        displayName: f.displayName,
        avatarUrl: f.avatarUrl || undefined,
        creatorId: f.creatorId,
        liveStreamId: f.isLive ? f.liveStreamId : null,
      });
    }
  }
  for (const u of users) {
    if (seenPeople.has(u.username)) continue;
    seenPeople.add(u.username);
    people.push(u);
  }
  people.sort((x, y) => Number(!!y.liveStreamId) - Number(!!x.liveStreamId));

  // Shows whose start time is still ahead. A scheduled show with no time, or
  // one whose time has passed, is not something to promise a visitor.
  const upcoming = streams
    .filter((st) => st.status === 'SCHEDULED' && st.scheduledFor && new Date(st.scheduledFor).getTime() > Date.now())
    .sort((x, y) => new Date(x.scheduledFor!).getTime() - new Date(y.scheduledFor!).getTime())
    .slice(0, 8);

  // The grid: live rooms lead, then videos.
  const tiles: Tile[] = [
    ...streams.filter((st) => st.status === 'LIVE').map((st): Tile => ({
      key: `s:${st.id}`,
      href: `/stream/${st.id}`,
      image: st.thumbnailUrl || (st.muxPlaybackId ? `https://image.mux.com/${st.muxPlaybackId}/thumbnail.jpg?width=360&height=640&fit_mode=smartcrop` : null),
      motion: null,
      videoUrl: null,
      live: true,
      house: false,
      label: st.creator.displayName || st.creator.username || st.title,
      count: st.viewerCount,
    })),
    ...reels.map((r): Tile => ({
      key: `r:${r.id}`,
      href: `/reels/${r.id}`,
      image: r.thumbnailUrl || (r.muxPlaybackId ? `https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=360&height=640&fit_mode=smartcrop` : null),
      motion: r.muxPlaybackId ? `https://image.mux.com/${r.muxPlaybackId}/animated.webp?width=320&fps=12&start=1&end=5` : null,
      videoUrl: r.muxPlaybackId ? null : r.videoUrl || null,
      live: false,
      house: !!r.creator?.username?.startsWith('bwm.'),
      label: r.creator?.displayName || r.caption || '',
      count: r.viewsCount,
    })),
  ];

  return (
    <Layout>
      <Head>
        <title>Search - Be With Me</title>
      </Head>

      <div className="min-h-screen celebration-canvas">
        {/* ─── Search bar ─── */}
        <div className="sticky top-14 z-40 bg-ink-950/85 backdrop-blur-2xl">
          <div className="max-w-[630px] mx-auto px-4 py-3">
            <div className="relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-accent-cyan/70 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Creators, reels, hashtags…"
                className="input-couture !pl-11 min-h-[48px] text-sm"
              />
            </div>
          </div>
          {/* ─── Category chips — the explore nav bar ─── */}
          <div className="max-w-[630px] mx-auto px-4 pb-2.5">
            <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1">
              <button
                onClick={() => setCategory('')}
                className={`flex-shrink-0 min-h-[44px] px-3.5 py-1.5 rounded-full text-[13px] font-semibold border transition-all no-select ${
                  category === ''
                    ? 'bg-white/[0.12] border-white/30 text-white'
                    : 'bg-white/[0.04] border-white/10 text-tertiary'
                }`}
              >
                ✨ All
              </button>
              {CATEGORIES.filter(
                (c) => !activeCategories || activeCategories.includes(c.id) || category === c.id
              ).map((c) => (
                <button
                  key={c.id}
                  onClick={() => setCategory(category === c.id ? '' : c.id)}
                  className={`flex-shrink-0 min-h-[44px] px-3.5 py-1.5 rounded-full text-[13px] font-semibold border transition-all no-select ${
                    category === c.id
                      ? 'bg-brand-500/25 border-brand-400/60 text-white shadow-glow'
                      : 'bg-white/[0.04] border-white/10 text-tertiary'
                  }`}
                >
                  {c.icon} {c.label}
                </button>
              ))}
            </div>
          </div>
          {/* neon hairline seam */}
          <div
            className="pointer-events-none absolute bottom-0 inset-x-0 h-px bg-gradient-to-r from-brand-500/25 via-accent-violet/30 to-accent-cyan/25"
            aria-hidden
          />
        </div>

        <div className="max-w-[630px] mx-auto px-4 pb-24 safe-area-pb pt-5">
          {category === 'education' && (
            <Link
              href="/classes"
              className="mb-4 flex items-center justify-between glass-card !rounded-2xl px-4 py-3 border !border-accent-cyan/25 hover:!border-accent-cyan/50 transition-colors"
            >
              <span className="text-sm font-semibold text-white">🎓 Live classes — learn with a teacher in real time</span>
              <span className="text-accent-cyan text-sm font-bold flex-shrink-0 ml-3">Browse →</span>
            </Link>
          )}
          {error && (
            <p className="text-tertiary text-xs text-center mb-4">{error}</p>
          )}

          {/* ─── People: ringed pictures in a row, live first ─── */}
          {people.length > 0 && (
            <section className="mb-5">
              <div className="flex gap-3.5 overflow-x-auto scrollbar-hide -mx-4 px-4 pt-2 pb-1">
                {people.map((u) => {
                  const isFollowing = !!u.creatorId && followed.has(u.creatorId);
                  const canFollow = !!u.creatorId && u.id !== myId && !u.liveStreamId && !isFollowing;
                  return (
                    <div key={u.id} className="relative flex-shrink-0 w-[76px] text-center">
                      <Link
                        href={u.liveStreamId ? `/stream/${u.liveStreamId}` : `/profile/${u.username}`}
                        className="block no-select active:opacity-70"
                      >
                        <span className="relative inline-block">
                          <RingAvatar name={u.username} avatarUrl={u.avatarUrl} size={72} live={!!u.liveStreamId} quiet={!u.creatorId} />
                          {u.liveStreamId && (
                            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-1.5 rounded bg-live text-white text-[10px] font-extrabold leading-4 border border-ink-950">LIVE</span>
                          )}
                        </span>
                        <p className="mt-2 text-white text-[12px] font-semibold truncate">{u.displayName}</p>
                        <p className="text-white/50 text-[11px] truncate">@{u.username}</p>
                      </Link>
                      {canFollow && (
                        <button
                          type="button"
                          onClick={() => toggleFollow(u.creatorId!)}
                          aria-label={`Follow ${u.displayName}`}
                          className="absolute top-[52px] right-0 w-7 h-7 rounded-full bg-gold-400 text-ink-950 border-2 border-ink-950 flex items-center justify-center active:scale-90 transition-transform no-select"
                        >
                          <Plus className="w-4 h-4" strokeWidth={3} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ─── Trending tags ─── */}
          {tags.length > 0 && (
            <section className="mb-5 animate-rise">
              <h3 className="text-[11px] font-semibold text-accent-amber/80 uppercase tracking-[0.28em] mb-3 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5" />
                {query ? 'Tags' : 'Trending'}
              </h3>
              <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-4 px-4">
                {tags.slice(0, 20).map((t) => (
                  <button
                    key={t.tag}
                    onClick={() => setQuery(`#${t.tag}`)}
                    className="glimmer overflow-hidden flex-shrink-0 flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-full bg-white/[0.04] border border-white/10 hover:border-accent-amber/40 hover:bg-white/[0.07] active:scale-[0.97] transition-all duration-200 no-select"
                  >
                    <Hash className="w-3 h-3 text-brand-400" />
                    <span className="text-sm text-white">{t.tag}</span>
                    <span className="text-[11px] text-accent-amber/60">{t.count}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* ─── Coming up: shows with a start time still ahead, in a sideways row ─── */}
          {!query && upcoming.length > 0 && (
            <section className="mb-5">
              <h3 className="text-[11px] font-semibold text-accent-cyan/90 uppercase tracking-[0.28em] mb-3">Coming up</h3>
              <div className="flex gap-2.5 overflow-x-auto scrollbar-hide -mx-4 px-4">
                {upcoming.map((s) => (
                  <Link
                    key={s.id}
                    href={`/class/${s.id}`}
                    className="flex-shrink-0 w-[230px] flex items-center gap-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] px-3 py-3 no-select active:opacity-70"
                  >
                    <RingAvatar name={s.creator.username || s.id} avatarUrl={s.creator.avatarUrl} size={44} quiet />
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-[13px] font-bold truncate">{s.title}</p>
                      <p className="text-accent-cyan text-[11px] font-semibold truncate">
                        {new Date(s.scheduledFor!).toDateString() === new Date().toDateString()
                          ? `Today ${new Date(s.scheduledFor!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                          : new Date(s.scheduledFor!).toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                        <span className="text-tertiary font-normal"> · {s.creator.displayName || s.creator.username}</span>
                      </p>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── The grid: lives and videos together, one tall tile in every five ─── */}
          {tiles.length > 0 && (
            <section className="-mx-4 sm:mx-0">
              <div className="grid grid-cols-3 grid-flow-row-dense gap-[2px]">
                {tiles.map((t, i) => {
                  const block = Math.floor(i / 5);
                  const tall = i % 5 === 0 && i + 4 < tiles.length;
                  const place = tall ? `row-span-2 ${block % 2 === 0 ? 'col-start-3' : 'col-start-1'}` : 'aspect-square';
                  return (
                    <Link
                      key={t.key}
                      href={t.href}
                      className={`group relative ${place} bg-ink-800 overflow-hidden no-select`}
                    >
                      {t.videoUrl && (tall || !t.image) ? (
                        <video
                          src={tall ? t.videoUrl : `${t.videoUrl}#t=0.5`}
                          poster={t.image || undefined}
                          muted
                          loop
                          autoPlay={tall}
                          playsInline
                          preload="metadata"
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      ) : (tall && t.motion) || t.image ? (
                        <img
                          src={(tall && t.motion) || t.image!}
                          alt=""
                          loading="lazy"
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-brand-500/15 to-violet-deep/20">
                          {t.live ? <Radio className="w-6 h-6 text-decorative" /> : <Play className="w-6 h-6 text-decorative" />}
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-ink-950/75 via-transparent to-transparent pointer-events-none" />
                      {t.live ? (
                        <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-live text-white">
                          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                          LIVE
                        </span>
                      ) : t.house ? (
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-ink-950/70 text-secondary text-[11px] font-bold">BWM</span>
                      ) : null}
                      <div className="absolute bottom-1.5 left-2 right-2 flex items-center gap-1 text-[11px] text-white font-semibold">
                        {t.live ? (
                          <span className="truncate">{t.label}</span>
                        ) : (
                          <>
                            <Play className="w-2.5 h-2.5 fill-white flex-shrink-0" />
                            <span>{t.count >= 1000 ? `${(t.count / 1000).toFixed(1)}K` : t.count}</span>
                            {tall && t.label && <span className="truncate font-normal text-white/75 ml-1">{t.label}</span>}
                          </>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          {/* ─── Empty state — CSS celebration orb, no WebGL ─── */}
          {isEmpty && (
            <div className="text-center pt-12 pb-16 animate-blur-in">
              <div className="relative w-24 h-24 mx-auto mb-6 pointer-events-none" aria-hidden>
                <div className="absolute inset-0 rounded-full gradient-celebration opacity-25 blur-2xl animate-glow-breathe" />
                <div className="absolute inset-3 rounded-full neon-hairline flex items-center justify-center animate-float">
                  <Search className="w-7 h-7 text-accent-cyan" />
                </div>
              </div>
              <h2 className="text-3xl font-bold tracking-tight text-white mb-2 leading-[1.02]">
                Nothing here <span className="text-celebration">yet</span>
              </h2>
              <p className="text-tertiary text-sm max-w-[260px] mx-auto leading-relaxed">
                No results for &ldquo;{query}&rdquo; — try a creator&rsquo;s name or a trending tag.
              </p>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
}
