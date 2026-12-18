import Head from 'next/head';
import Link from 'next/link';
import { useState, useEffect, useCallback } from 'react';
import { Layout } from '@/components/layout/Layout';
import { Search, TrendingUp, User as UserIcon, Hash, Play, Radio } from 'lucide-react';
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
  caption?: string;
  viewsCount: number;
  likesCount: number;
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
      setUsers(data.users || []);
      setReels(data.reels || []);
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

          {/* ─── Creators — the point of this screen, so they come first ─── */}
          {users.length > 0 && (
            <section className="mb-7">
              <h3 className="text-[15px] font-bold text-white mb-3">
                {query ? 'Creators' : 'Creators to follow'}
              </h3>
              <div className="divide-y divide-white/[0.07] rounded-2xl bg-white/[0.03] border border-white/[0.08] overflow-hidden">
                {users.map((u) => {
                  const cat = CATEGORIES.find((c) => c.id === u.category)?.label;
                  const n = u.followerCount || 0;
                  const facts = [cat, n > 0 ? `${n >= 1000 ? `${(n / 1000).toFixed(1)}K` : n} follower${n === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
                  const isFollowing = !!u.creatorId && followed.has(u.creatorId);
                  return (
                    <div key={u.id} className="flex items-center gap-3 px-3 py-3 min-h-[68px]">
                      <Link
                        href={u.liveStreamId ? `/stream/${u.liveStreamId}` : `/profile/${u.username}`}
                        className="flex items-center gap-3 min-w-0 flex-1 no-select active:opacity-70"
                      >
                        <div className={`relative w-[52px] h-[52px] rounded-full p-[2px] flex-shrink-0 ${u.liveStreamId ? 'bg-live' : 'bg-white/10'}`}>
                          <div className="w-full h-full rounded-full overflow-hidden bg-ink-800 border-2 border-ink-950">
                            {u.avatarUrl ? (
                              <img src={u.avatarUrl} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-base font-bold text-primary">
                                {u.displayName.charAt(0)}
                              </div>
                            )}
                          </div>
                          {u.liveStreamId && (
                            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-1.5 rounded bg-live text-paper text-[10px] font-extrabold leading-4">LIVE</span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-white text-[15px] truncate">{u.displayName}</p>
                          <p className="text-white/60 text-[13px] truncate">
                            @{u.username}{facts ? ` · ${facts}` : ''}
                          </p>
                        </div>
                      </Link>
                      {u.liveStreamId ? (
                        <Link href={`/stream/${u.liveStreamId}`} className="q-btn q-btn-live !min-h-[36px] !px-4 text-[13px] flex-shrink-0">Watch</Link>
                      ) : u.creatorId && u.id !== myId ? (
                        <button
                          onClick={() => toggleFollow(u.creatorId!)}
                          className={`q-btn ${isFollowing ? 'q-btn-quiet' : 'q-btn-gold'} !min-h-[36px] !px-4 text-[13px] flex-shrink-0`}
                        >
                          {isFollowing ? 'Following' : 'Follow'}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ─── Featured — the hand-curated shelf, always first ─── */}
          {!query && featured.length > 0 && (
            <section className="mb-7 animate-rise" style={{ animationDelay: '80ms' }}>
              <h3 className="text-[11px] font-semibold text-accent-amber/90 uppercase tracking-[0.28em] mb-3">
                ✦ Featured
              </h3>
              <div className="flex gap-3 overflow-x-auto scrollbar-hide -mx-1 px-1 pb-1">
                {featured.map((f) => (
                  <Link
                    key={f.creatorId}
                    href={f.isLive && f.liveStreamId ? `/stream/${f.liveStreamId}` : `/profile/${f.username}`}
                    className="flex-shrink-0 w-[132px] rounded-2xl bg-white/[0.04] border border-white/[0.08] hover:border-accent-amber/40 transition-colors p-3 text-center no-select"
                  >
                    <div className={`relative w-16 h-16 mx-auto mb-2 rounded-full p-[2.5px] ${
                      f.isLive ? 'bg-gradient-to-tr from-live via-brand-500 to-accent-magenta animate-pulse-live' : 'bg-white/15'
                    }`}>
                      <div className="w-full h-full rounded-full overflow-hidden border-2 border-ink-950 bg-ink-800">
                        {f.avatarUrl ? (
                          <img src={f.avatarUrl} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-primary font-bold text-lg">
                            {(f.displayName || '?').charAt(0)}
                          </div>
                        )}
                      </div>
                      {f.isLive && (
                        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-1.5 py-px rounded-full bg-live text-white text-[11px] font-extrabold uppercase border border-ink-950 leading-tight">
                          Live
                        </span>
                      )}
                    </div>
                    <p className="text-white text-[13px] font-bold truncate">{f.displayName}</p>
                    <p className="text-tertiary text-[11px] truncate">
                      {f.isLive ? `${f.viewerCount} watching` : `@${f.username}`}
                    </p>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── Live now (viewer-ranked) ─── */}
          {streams.filter((s) => s.status === 'LIVE').length > 0 && (
            <section className="mb-7 animate-rise" style={{ animationDelay: '120ms' }}>
              <h3 className="text-[11px] font-semibold text-live/90 uppercase tracking-[0.28em] mb-3 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" />
                Live now
              </h3>
              <div className="grid grid-cols-3 gap-1.5">
                {streams.filter((s) => s.status === 'LIVE').map((s) => (
                  <Link
                    key={s.id}
                    href={`/stream/${s.id}`}
                    className="group relative aspect-[9/16] bg-ink-800 rounded-xl overflow-hidden border border-white/[0.06] no-select"
                  >
                    {(s.thumbnailUrl || s.muxPlaybackId) ? (
                      <img
                        src={s.thumbnailUrl || `https://image.mux.com/${s.muxPlaybackId}/thumbnail.jpg?width=240&height=426`}
                        alt=""
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-brand-500/15 to-violet-deep/20">
                        <Radio className="w-6 h-6 text-decorative" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-ink-950/85 via-transparent to-transparent pointer-events-none" />
                    <span
                      className={`absolute top-1.5 left-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold tracking-wide backdrop-blur-md ${
                        s.status === 'LIVE'
                          ? 'bg-live/80 text-white'
                          : 'bg-white/15 text-primary border border-white/20'
                      }`}
                    >
                      {s.status === 'LIVE' && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
                      {s.status === 'LIVE' ? 'LIVE' : 'Soon'}
                    </span>
                    <div className="absolute bottom-1.5 left-1.5 right-1.5">
                      <p className="text-white text-[12px] font-bold truncate">{s.creator.displayName || s.creator.username}</p>
                      <p className="text-secondary text-[11px] truncate">{s.title}</p>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── Tonight — scheduled shows w/ time + RSVP landing ─── */}
          {streams.filter((s) => s.status === 'SCHEDULED').length > 0 && (
            <section className="mb-7 animate-rise" style={{ animationDelay: '140ms' }}>
              <h3 className="text-[11px] font-semibold text-accent-cyan/90 uppercase tracking-[0.28em] mb-3">
                🕘 Tonight &amp; upcoming
              </h3>
              <div className="space-y-2">
                {streams.filter((s) => s.status === 'SCHEDULED').map((s) => (
                  <Link
                    key={s.id}
                    href={`/class/${s.id}`}
                    className="flex items-center gap-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] hover:border-accent-cyan/40 transition-colors px-3.5 py-3 no-select"
                  >
                    <div className="w-11 h-11 rounded-full overflow-hidden bg-ink-800 flex-shrink-0 border border-white/10">
                      {s.creator.avatarUrl ? (
                        <img src={s.creator.avatarUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-secondary font-bold">
                          {(s.creator.displayName || '?').charAt(0)}
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-[13px] font-bold truncate">{s.title}</p>
                      <p className="text-tertiary text-[11px] truncate">{s.creator.displayName || s.creator.username}</p>
                    </div>
                    {s.scheduledFor && (
                      <span className="flex-shrink-0 px-2.5 py-1 rounded-full bg-accent-cyan/10 border border-accent-cyan/35 text-accent-cyan text-[11px] font-bold whitespace-nowrap">
                        {new Date(s.scheduledFor).toDateString() === new Date().toDateString()
                          ? new Date(s.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                          : new Date(s.scheduledFor).toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── Reels grid (house content labeled honestly as BWM Picks) ─── */}
          {reels.filter((r: any) => !r.creator?.username?.startsWith('bwm.')).length > 0 && (
            <section className="animate-rise" style={{ animationDelay: '160ms' }}>
              <h3 className="text-[11px] font-semibold text-accent-magenta/80 uppercase tracking-[0.28em] mb-3 flex items-center gap-1.5">
                <Play className="w-3.5 h-3.5" />
                {query ? 'Reels' : 'Trending Reels'}
              </h3>
              <div className="grid grid-cols-3 gap-1.5">
                {reels.filter((r: any) => !r.creator?.username?.startsWith('bwm.')).map((r) => (
                  <Link
                    key={r.id}
                    href={`/reels/${r.id}`}
                    className="group relative aspect-[9/16] bg-ink-800 rounded-xl overflow-hidden border border-white/[0.06] no-select"
                  >
                    {(r.thumbnailUrl || r.muxPlaybackId) ? (
                      <img
                        src={r.thumbnailUrl || `https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=240&height=426`}
                        alt=""
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Play className="w-6 h-6 text-decorative" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-ink-950/80 via-transparent to-transparent pointer-events-none" />
                    <div className="absolute bottom-1.5 left-1.5 flex items-center gap-0.5 text-[11px] text-white font-semibold">
                      <Play className="w-2.5 h-2.5 fill-white" />
                      {r.viewsCount >= 1000 ? `${(r.viewsCount / 1000).toFixed(1)}K` : r.viewsCount}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── BWM Picks — house channels, labeled as house content ─── */}
          {!query && reels.filter((r: any) => r.creator?.username?.startsWith('bwm.')).length > 0 && (
            <section className="mt-7 animate-rise" style={{ animationDelay: '200ms' }}>
              <h3 className="text-[11px] font-semibold text-tertiary uppercase tracking-[0.28em] mb-1">
                BWM Picks
              </h3>
              <p className="text-decorative text-[11px] mb-3">Curated clips from the house channels</p>
              <div className="grid grid-cols-3 gap-1.5">
                {reels.filter((r: any) => r.creator?.username?.startsWith('bwm.')).map((r) => (
                  <Link
                    key={r.id}
                    href={`/reels/${r.id}`}
                    className="group relative aspect-[9/16] bg-ink-800 rounded-xl overflow-hidden border border-white/[0.06] no-select"
                  >
                    {(r.thumbnailUrl || r.muxPlaybackId) ? (
                      <img
                        src={r.thumbnailUrl || `https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=240&height=426`}
                        alt=""
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Play className="w-6 h-6 text-decorative" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-ink-950/80 via-transparent to-transparent pointer-events-none" />
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-ink-950/70 text-secondary text-[11px] font-bold">
                      BWM
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* ─── Trending tags ─── */}
          {tags.length > 0 && (
            <section className="mb-7 animate-rise">
              <h3 className="text-[11px] font-semibold text-accent-amber/80 uppercase tracking-[0.28em] mb-3 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5" />
                {query ? 'Tags' : 'Trending'}
              </h3>
              <div className="flex flex-wrap gap-2">
                {tags.slice(0, query ? 20 : 8).map((t) => (
                  <button
                    key={t.tag}
                    onClick={() => setQuery(`#${t.tag}`)}
                    className="glimmer overflow-hidden flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-full bg-white/[0.04] border border-white/10 hover:border-accent-amber/40 hover:bg-white/[0.07] active:scale-[0.97] transition-all duration-200 no-select"
                  >
                    <Hash className="w-3 h-3 text-brand-400" />
                    <span className="text-sm text-white">{t.tag}</span>
                    <span className="text-[11px] text-accent-amber/60">{t.count}</span>
                  </button>
                ))}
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
