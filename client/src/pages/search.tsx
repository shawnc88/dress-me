import Head from 'next/head';
import Link from 'next/link';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Play, Radio, Search, X } from 'lucide-react';
// Straight from the file: the results must not wait for a lazy wrapper.
import PullToRefresh from '@/components/touch/PullToRefresh';
import { count } from '@/components/home/ClipApron';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { LiveTag } from '@/components/ui/LiveTag';
import { NotificationBell } from '@/components/ui/NotificationBell';
import { RingAvatar } from '@/components/ui/RingAvatar';
import { Row } from '@/components/ui/Row';
import { StreakBanner } from '@/components/ui/StreakBanner';
import { goSignIn } from '@/lib/signIn';
import { apiFetch, fetchWithTimeout } from '@/utils/api';
import { categoryHue } from '@/lib/hue';
import { CATEGORIES } from '@/lib/categories';
import { isHouseAccount } from '@/lib/shows';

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
  const [browsed, setBrowsed] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const still = useReducedMotion();

  /** Both say whether they reached the server, for a pull to refresh. */
  const search = useCallback(async (q: string): Promise<boolean> => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (queryRef.current !== q) return true;
      setError('');
      setUsers(data.users || []);
      // With no search typed, the grid belongs to the browse request, which
      // may already have answered; this one only fills an empty grid.
      if (q) setReels(data.reels || []);
      else setReels((prev) => (prev.length ? prev : data.reels || []));
      setTags(data.tags || []);
      return true;
    } catch {
      if (queryRef.current === q) setError(q ? "Search didn't work." : "Can't reach Be With Me.");
      return false;
    } finally {
      if (queryRef.current === q) { setLoading(false); setBrowsed(true); }
    }
  }, []);

  // Nothing typed: live rooms and clips together, filterable by category
  const explore = useCallback(async (cat: string): Promise<boolean> => {
    try {
      const data = await apiFetch(`/api/search/explore${cat ? `?category=${encodeURIComponent(cat)}` : ''}`);
      // Typed a search while this was loading: the search results stay.
      if (queryRef.current) return true;
      setStreams(data.streams || []);
      setFeatured(data.featured || []);
      // A category with nothing behind it is not offered
      if (Array.isArray(data.activeCategories)) setActiveCategories(data.activeCategories);
      // Explore's reel ranking replaces the plain-trending reels in this mode
      if (Array.isArray(data.reels)) setReels(data.reels);
      return true;
    } catch { return false; }
  }, []);

  const refresh = async () => {
    const reached = await Promise.all(query ? [search(query)] : [search(''), explore(category)]);
    if (reached.includes(false)) throw new Error('refresh');
  };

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
    setLoading(true);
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
    if (!token) { goSignIn(); return; }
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

  const isEmpty = !loading && !error && !!query && users.length === 0 && reels.length === 0 && tags.length === 0;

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
  // Live first, house and review accounts last.
  people.sort((x, y) =>
    Number(!!y.liveStreamId) - Number(!!x.liveStreamId) || Number(isHouseAccount(x.username)) - Number(isHouseAccount(y.username)));

  // The grid: live rooms lead, then people's clips, then house channels.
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
      count: 0,
    })),
    ...reels.map((r): Tile => ({
      key: `r:${r.id}`,
      href: `/reels/${r.id}`,
      image: r.thumbnailUrl || (r.muxPlaybackId ? `https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=360&height=640&fit_mode=smartcrop` : null),
      motion: r.muxPlaybackId ? `https://image.mux.com/${r.muxPlaybackId}/animated.webp?width=320&fps=12&start=1&end=5` : null,
      videoUrl: r.muxPlaybackId ? null : r.videoUrl || null,
      live: false,
      house: isHouseAccount(r.creator?.username),
      label: r.creator?.displayName || r.caption || '',
      count: r.viewsCount,
    })).sort((x, y) => Number(x.house) - Number(y.house)),
  ];

  const canFollow = (u: SearchUser) => !!u.creatorId && u.id !== myId && !u.liveStreamId;
  const placeOf = (u: SearchUser) => (u.liveStreamId ? `/stream/${u.liveStreamId}` : `/profile/${u.username}`);
  const categories = CATEGORIES.filter((c) => !activeCategories || activeCategories.includes(c.id) || category === c.id);

  return (
    <>
      <Head>
        <title>Search - Be With Me</title>
      </Head>
      <StreakBanner />

      <div className="min-h-screen bg-ground text-primary" style={{ paddingBottom: 'calc(var(--tabbar-h) + 28px)' }}>
        <header className="mx-auto flex h-[60px] max-w-[630px] items-center pl-4 pr-1.5">
          <h1 className="t-h1 mr-auto">Search</h1>
          {myId ? <NotificationBell /> : <Link href="/auth/login" className="top-action !w-auto px-2.5 text-body font-[650] text-primary">Log in</Link>}
        </header>

        {/* ─── Field and categories: stay in reach while the grid scrolls ─── */}
        <div className="sticky top-0 z-40 bg-ground">
          <form role="search" className="mx-auto max-w-[630px] px-4 pt-1" onSubmit={(e) => { e.preventDefault(); fieldRef.current?.blur(); }}>
            <div className="relative">
              <label htmlFor="search" className="sr-only">Search people, clips and hashtags</label>
              <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-tertiary" strokeWidth={1.9} />
              <input
                id="search"
                ref={fieldRef}
                type="text"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="People, clips, hashtags"
                className="input-field !pl-[46px] !pr-12"
              />
              {query && (
                <button type="button" onClick={() => { setQuery(''); fieldRef.current?.focus(); }} aria-label="Clear" className="top-action absolute right-0.5 top-0.5">
                  <X className="h-5 w-5" strokeWidth={1.9} />
                </button>
              )}
            </div>
          </form>
          {!query && categories.length > 0 && (
            <div role="group" aria-label="Category" className="scrollbar-hide mx-auto flex max-w-[630px] gap-1 overflow-x-auto px-4 pb-1.5 pt-2.5">
              {[{ id: '', label: 'All' }, ...categories].map((c) => (
                <button
                  key={c.id || 'all'}
                  type="button"
                  onClick={() => setCategory(category === c.id ? '' : c.id)}
                  aria-pressed={category === c.id}
                  data-hue={categoryHue(c.id)}
                  className={`h-11 min-w-[44px] flex-none whitespace-nowrap rounded-full px-3.5 text-chat transition-opacity duration-[90ms] active:opacity-60 ${
                    category === c.id ? 'on-field font-[650]' : 'text-tertiary first:-ml-3.5'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <PullToRefresh onRefresh={refresh} disabled={!browsed}>
        <div className="mx-auto max-w-[630px] px-4 pt-2" aria-busy={loading || undefined}>
          {error && tiles.length === 0 && people.length === 0 && (
            <EmptyLine
              title={error}
              detail="Check your connection and try again."
              action={{ label: 'Try again', onClick: () => { search(query); if (!query) explore(category); } }}
            />
          )}

          {!query && category === 'education' && (
            <div className="mb-3"><Row title="Live classes" detail="Learn with a teacher, live" href="/classes" /></div>
          )}

          {/* ─── People: a row to browse, a list once something is typed ─── */}
          {people.length > 0 && !query && (
            <section aria-label="People" className="mb-6">
              <div className="scrollbar-hide -mx-4 flex gap-3 overflow-x-auto px-4 pb-2 pt-1">
                {people.map((u) => {
                  const isFollowing = !!u.creatorId && followed.has(u.creatorId);
                  return (
                    <div key={u.id} className="w-[88px] flex-none text-center">
                      <Link href={placeOf(u)} className="block transition-opacity duration-[90ms] active:opacity-60">
                        <span className="flex h-[76px] justify-center"><RingAvatar name={u.displayName} avatarUrl={u.avatarUrl} hueKey={u.username} size={76} live={!!u.liveStreamId} /></span>
                        <span className="mt-1.5 block truncate text-label text-primary">{u.displayName}</span>
                      </Link>
                      {/* One height for both, so a live person stands level with the rest. */}
                      <div className="mt-1.5 flex h-9 items-center justify-center">
                      {u.liveStreamId ? (
                        <LiveTag />
                      ) : canFollow(u) && (
                        <button
                          type="button"
                          onClick={() => toggleFollow(u.creatorId!)}
                          aria-pressed={isFollowing}
                          aria-label={`Follow ${u.displayName}`}
                          className={`q-btn q-btn-sm !px-3 !text-[13px] ${isFollowing ? 'text-tertiary' : 'q-btn-quiet'}`}
                        >
                          {isFollowing ? 'Following' : 'Follow'}
                        </button>
                      )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {people.length > 0 && query && (
            <ul aria-label="People" className="mb-5">
              {people.map((u) => {
                const isFollowing = !!u.creatorId && followed.has(u.creatorId);
                return (
                  <li key={u.id} className="flex min-h-[64px] items-center gap-3 border-t border-hairline first:border-t-0">
                    <Link href={placeOf(u)} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 transition-opacity duration-[90ms] active:opacity-60">
                      <Face hueKey={u.username} name={u.displayName} src={u.avatarUrl} size={44} live={!!u.liveStreamId} />
                      <span className="min-w-0 flex-1">
                        <span className="t-name block truncate">{u.displayName}</span>
                        <span className="block truncate text-body text-secondary">@{u.username}</span>
                      </span>
                      {u.liveStreamId && <LiveTag />}
                    </Link>
                    {canFollow(u) && (
                      <button
                        type="button"
                        onClick={() => toggleFollow(u.creatorId!)}
                        aria-pressed={isFollowing}
                        aria-label={`Follow ${u.displayName}`}
                        className="q-btn q-btn-sm q-btn-quiet flex-none"
                      >
                        {isFollowing ? 'Following' : 'Follow'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* ─── Hashtags that match ─── */}
          {query && tags.length > 0 && (
            <section aria-label="Hashtags" className="mb-5">
              <div className="scrollbar-hide -mx-4 flex gap-2 overflow-x-auto px-4">
                {tags.slice(0, 20).map((t) => (
                  <button key={t.tag} type="button" onClick={() => setQuery(`#${t.tag}`)} className="q-btn q-btn-quiet flex-none">#{t.tag}</button>
                ))}
              </div>
            </section>
          )}

          {/* ─── The grid: lives and videos together, one tall tile in every five ─── */}
          {tiles.length > 0 && (
            <section aria-label="Clips" className="-mx-4 sm:mx-0">
              <div className="grid grid-flow-row-dense grid-cols-3 gap-[2px]">
                {tiles.map((t, i) => {
                  const block = Math.floor(i / 5);
                  const tall = i % 5 === 0 && i + 4 < tiles.length;
                  const place = tall ? `row-span-2 ${block % 2 === 0 ? 'col-start-3' : 'col-start-1'}` : 'aspect-square';
                  const moving = tall && !still;
                  return (
                    <Link
                      key={t.key}
                      href={t.href}
                      aria-label={t.live ? `${t.label} is live` : `Clip by ${t.label || 'someone'}`}
                      className={`relative ${place} overflow-hidden bg-ink-900 transition-opacity duration-[90ms] active:opacity-60`}
                    >
                      {t.videoUrl && (moving || !t.image) ? (
                        <video
                          src={moving ? t.videoUrl : `${t.videoUrl}#t=0.5`}
                          poster={t.image || undefined}
                          muted
                          loop
                          autoPlay={moving}
                          playsInline
                          preload="metadata"
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : (moving && t.motion) || t.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={(moving && t.motion) || t.image!} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} className="absolute inset-0 h-full w-full object-cover" />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center text-tertiary">
                          {t.live ? <Radio className="h-6 w-6" strokeWidth={1.9} /> : <Play className="h-6 w-6" strokeWidth={1.9} />}
                        </span>
                      )}
                      {t.live && <LiveTag className="absolute left-2 top-2" />}
                      {(t.live || tall || t.count > 0) && (
                        <>
                          <span aria-hidden className="scrim-bottom !h-16" />
                          <span className="absolute inset-x-2 bottom-1.5 flex items-center gap-1 text-label text-[#fff]">
                            {!t.live && t.count > 0 && (
                              <span className="flex flex-none items-center gap-1 tabular-nums">
                                <Play aria-hidden className="h-3 w-3 fill-current" />
                                {count(t.count)}
                              </span>
                            )}
                            {(t.live || tall) && t.label && <span className={`truncate ${!t.live && t.count > 0 ? 'ml-1 font-normal' : ''}`}>{t.label}</span>}
                          </span>
                        </>
                      )}
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          {isEmpty && (
            <EmptyLine title={`Nothing for "${query.length > 24 ? `${query.slice(0, 24)}...` : query}".`} detail="Try a name, or fewer letters." action={{ label: 'Clear search', onClick: () => setQuery('') }} />
          )}
          {!query && browsed && !error && tiles.length === 0 && (
            <EmptyLine title={category ? 'Nothing here yet.' : 'No clips yet.'} detail={category ? 'Pick another category.' : undefined} />
          )}
        </div>
        </PullToRefresh>
      </div>
    </>
  );
}
