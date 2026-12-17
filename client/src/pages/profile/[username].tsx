import { ImageLightbox } from '@/components/ui/ImageLightbox';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Layout } from '@/components/layout/Layout';
import { UserPlus, UserCheck, Radio, Film, Grid3X3, Loader2, ArrowLeft, Gift, MessageCircle, Play, Star, TrendingUp, Zap } from 'lucide-react';
import Link from 'next/link';
import { SubscribeTierSheet } from '@/components/subscription/SubscribeTierSheet';
import { VipValueCard } from '@/components/monetization/VipValueCard';
import { TierComparisonSheet } from '@/components/monetization/TierComparisonSheet';
import { VipBadge } from '@/components/ui/VipBadge';
import { TiltCard } from '@/components/3d/couture/TiltCard';
import { ShareProfileButton, shareProfileUrl } from '@/components/ui/ShareProfileButton';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import GiftWall from '@/components/gift/GiftWall';
// Lane B4: the replay shelf entry under the show line.
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { ReplayGlyph } from '@/components/plus/PlusGlyphs';
import { fetchWithTimeout } from '@/utils/api';
import type { GetServerSideProps } from 'next';

// No ambient WebGL on this page — the hero is pure CSS (.celebration-canvas + .grain).
// 3D is reserved for live gift/entrance moments via the Live Effects Engine.

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

function formatCount(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

// Server-fetched subset of the profile, used ONLY for <head> tags so shared
// links unfurl with a real preview card (crawlers don't run the client fetch).
interface OgProfile {
  displayName: string;
  username: string;
  bio: string | null;
  avatarUrl: string | null;
}

// Meta tags rendered in EVERY page state — the loading-spinner HTML is what
// link crawlers actually receive, so the tags can't live only in the main return.
function ProfileHead({ og }: { og: OgProfile | null }) {
  if (!og) return <Head><title>Be With Me</title></Head>;
  const url = shareProfileUrl(og.username);
  const title = `${og.displayName} (@${og.username}) - Be With Me`;
  const desc = og.bio || `Follow ${og.displayName} live on BeWithMe — live rooms where fans actually hang out with creators.`;
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={desc} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={desc} />
      <meta property="og:url" content={url} />
      <meta property="og:type" content="profile" />
      <meta property="og:site_name" content="BeWithMe Live" />
      {og.avatarUrl && <meta property="og:image" content={og.avatarUrl} />}
      <meta name="twitter:card" content="summary" />
    </Head>
  );
}

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const username = String(ctx.params?.username || '');
  let og: OgProfile | null = null;
  // Tight timeout: a cold backend must degrade to generic tags, never hang
  // the page (the 2.1(a) infinite-spinner lesson applies server-side too).
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${API_URL}/api/users/profile/${encodeURIComponent(username)}`, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.user) {
        og = {
          displayName: data.user.displayName || username,
          username: data.user.username || username,
          bio: data.user.bio || null,
          avatarUrl: typeof data.user.avatarUrl === 'string' && data.user.avatarUrl.startsWith('http') ? data.user.avatarUrl : null,
        };
      }
    }
  } catch {}
  return { props: { og } };
};

export default function PublicProfile({ og }: { og: OgProfile | null }) {
  const router = useRouter();
  const { username } = router.query;
  const [user, setUser] = useState<any>(null);
  const [reels, setReels] = useState<any[]>([]);
  const [posts, setPosts] = useState<any[]>([]);
  const [liveStream, setLiveStream] = useState<any>(null);
  const [nextShow, setNextShow] = useState<any>(null);
  const [externalPosts, setExternalPosts] = useState<{ id: string; platform: string; url: string; title: string; thumbnailUrl: string | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [following, setFollowing] = useState(false);
  const [tab, setTab] = useState<'reels' | 'posts'>('reels');
  // Lane B4: drives the replays row's locked/unlocked face.
  const { plus: viewerPlus } = usePlus();
  const [showGift, setShowGift] = useState(false);
  const [giftWallKey, setGiftWallKey] = useState(0);
  const [reminded, setReminded] = useState(false);
  const [showSubscribe, setShowSubscribe] = useState(false);
  const [showTierCompare, setShowTierCompare] = useState(false);
  const [mySubscription, setMySubscription] = useState<any>(null);

  useEffect(() => {
    if (!username) return;

    // Redirect if viewing own profile
    try {
      const me = JSON.parse(localStorage.getItem('user') || '{}');
      if (me.username === username) { router.replace('/profile'); return; }
    } catch {}

    setLoading(true);
    setError('');

    // Guard against a stale response landing after a fast A→B profile switch,
    // and bound the request so a cold backend can't hang the spinner forever.
    let cancelled = false;

    fetchWithTimeout(`${API_URL}/api/users/profile/${username}`)
      .then(r => { if (!r.ok) throw new Error('User not found'); return r.json(); })
      .then(data => {
        if (cancelled) return;
        setUser(data.user);
        setReels(data.reels || []);
        setPosts(data.posts || []);
        setLiveStream(data.liveStream || null);
        setNextShow(data.nextShow || null);
        setExternalPosts(data.externalPosts || []);

        // Check follow status + subscription
        const token = localStorage.getItem('token');
        if (token && data.user.creatorProfile) {
          fetchWithTimeout(`${API_URL}/api/feed/following`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => r.ok ? r.json() : null)
            .then(d => { if (!cancelled && d?.following?.includes(data.user.creatorProfile.id)) setFollowing(true); })
            .catch(() => {});

          // Check fan subscription
          fetchWithTimeout(`${API_URL}/api/fan-subscriptions/check/${data.user.creatorProfile.id}`, {
            headers: { Authorization: `Bearer ${token}` },
          })
            .then(r => r.ok ? r.json() : null)
            .then(d => { if (!cancelled && d?.subscription) setMySubscription(d.subscription); })
            .catch(() => {});
        }
      })
      .catch(err => { if (!cancelled) setError(err.message || 'Could not load profile'); })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [username, router]);

  function handleFollow() {
    if (!user?.creatorProfile) return;
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }
    setFollowing(prev => !prev);
    fetch(`${API_URL}/api/feed/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ creatorId: user.creatorProfile.id }),
    })
      // fetch resolves on 4xx/5xx — revert the optimistic toggle on those too
      .then(r => { if (!r.ok) throw new Error(`follow ${r.status}`); })
      .catch(() => setFollowing(prev => !prev));
  }

  // Reuses the existing scheduled-stream RSVP (same rail that fires the T-15
  // push) — "Remind me" is not a second notification system.
  useEffect(() => {
    if (!nextShow?.id) { setReminded(false); return; }
    const token = localStorage.getItem('token');
    if (!token) return;
    let cancelled = false;
    fetchWithTimeout(`${API_URL}/api/streams/${nextShow.id}/rsvps`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d) setReminded(!!d.mine); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [nextShow?.id]);

  function remindMe() {
    if (!nextShow?.id) return;
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }
    const next = !reminded;
    setReminded(next);
    fetch(`${API_URL}/api/streams/${nextShow.id}/rsvp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
      .then(r => { if (!r.ok) throw new Error('rsvp'); return r.json(); })
      .then(d => setReminded(!!d.going))
      .catch(() => setReminded(!next));
  }

  const giftable = !!(user?.isCreator && user?.creatorProfile?.id && user?.creatorProfile?.isOnboarded !== false);

  // ─── Loading ───
  if (loading) {
    return (
      <Layout>
        <ProfileHead og={og} />
        <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-6 h-6 text-brand-400 animate-spin" />
          <p className="text-decorative text-[11px] tracking-[0.24em] uppercase">Loading profile</p>
        </div>
      </Layout>
    );
  }

  // ─── Error ───
  if (error || !user) {
    return (
      <Layout>
        <Head><title>User Not Found - Be With Me</title></Head>
        <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-8">
          <div className="w-16 h-16 rounded-full glass-couture !rounded-full flex items-center justify-center mb-4">
            <UserPlus className="w-8 h-8 text-white/20" />
          </div>
          <h2 className="text-white text-2xl font-extrabold tracking-tight mb-2">No one&rsquo;s here</h2>
          <p className="text-tertiary text-sm mb-6">This account may not exist</p>
          <button onClick={() => router.back()} className="btn-couture-ghost min-h-[44px] !py-2.5 text-sm flex items-center gap-2">
            <ArrowLeft className="w-4 h-4" /> Go Back
          </button>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <ProfileHead
        og={{
          displayName: user.displayName,
          username: user.username,
          bio: user.bio || null,
          avatarUrl: typeof user.avatarUrl === 'string' && user.avatarUrl.startsWith('http') ? user.avatarUrl : og?.avatarUrl || null,
        }}
      />

      {/* ─── Header: photo left, numbers right ─── */}
      <div className="max-w-[630px] mx-auto px-4 pt-5">
        <div className="flex flex-col items-center text-center">
          <div className="relative">
            <div className={`w-[104px] h-[104px] rounded-full p-[2px] ${
              liveStream
                ? 'bg-live'
                : user.isCreator
                  ? 'bg-gradient-to-tr from-gold-500 via-gold-400 to-brand-400'
                  : 'bg-white/15'
            }`}>
              <div className="w-full h-full rounded-full bg-surface-dark p-[3px]">
                <div className="w-full h-full rounded-full overflow-hidden bg-ink-700">
                  {user.avatarUrl ? (
                    <button type="button" onClick={() => setZoomSrc(user.avatarUrl)} aria-label="View profile photo" className="block w-full h-full">
                      <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
                    </button>
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <span className="font-display text-[38px] font-bold text-white">{user.displayName.charAt(0).toUpperCase()}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
            {liveStream && (
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-live text-[11px] font-bold tracking-wide text-paper border-2 border-surface-dark">
                LIVE
              </span>
            )}
          </div>

          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] leading-tight text-white mt-3.5">{user.displayName}</h1>
          <p className="text-tertiary text-[14px] leading-snug mt-0.5">@{user.username}</p>

          {/* The show line: live now, or when they are back */}
          {liveStream ? (
            <button
              onClick={() => router.push(`/stream/${liveStream.id}`)}
              className="mt-1 min-h-[44px] flex items-center gap-2 text-[14px] font-semibold text-live no-select"
            >
              <span className="w-2 h-2 rounded-full bg-live animate-pulse" aria-hidden />
              Live now · {liveStream.viewerCount || 0} watching
            </button>
          ) : user.isCreator && nextShow?.scheduledFor ? (
            <p className="mt-1 flex flex-wrap items-center justify-center gap-x-3 text-[14px] text-secondary">
              <button onClick={() => router.push(`/class/${nextShow.id}`)} className="min-h-[44px]">
                Next live{' '}
                <span className="text-white font-semibold">
                  {new Date(nextShow.scheduledFor).toLocaleDateString(undefined, { weekday: 'short' })}{' '}
                  {new Date(nextShow.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </span>
              </button>
              <button onClick={remindMe} aria-pressed={reminded} className="min-h-[44px] font-semibold text-gold-300">
                {reminded ? "You're on the list" : 'Remind me'}
              </button>
            </p>
          ) : user.isCreator ? (
            <p className="mt-2 flex items-center gap-1.5 text-[13px] text-tertiary">
              <span className="w-1.5 h-1.5 rounded-full bg-white/30" aria-hidden />
              Off stage · follow for the next one
            </p>
          ) : null}

          {user.bio ? (
            <p className="text-secondary text-[15px] leading-[1.45] mt-2.5 max-w-[300px] whitespace-pre-line">{user.bio}</p>
          ) : user.isCreator ? (
            <p className="text-secondary text-[15px] mt-2.5">New on Be With Me</p>
          ) : null}

          {/* Where else to find them */}
          {(() => {
            const sl = (user.creatorProfile?.socialLinks || {}) as Record<string, string>;
            const items = [
              sl.instagram && { label: 'Instagram', href: `https://www.instagram.com/${sl.instagram}` },
              sl.tiktok && { label: 'TikTok', href: `https://www.tiktok.com/@${sl.tiktok}` },
              sl.youtube && { label: 'YouTube', href: `https://www.youtube.com/@${sl.youtube}` },
            ].filter(Boolean) as { label: string; href: string }[];
            if (items.length === 0) return null;
            return (
              <p className="flex flex-wrap justify-center gap-x-4 mt-1">
                {items.map((it) => (
                  <a key={it.label} href={it.href} target="_blank" rel="noopener noreferrer" className="min-h-[36px] flex items-center text-[14px] font-semibold text-gold-300">
                    {it.label}
                  </a>
                ))}
              </p>
            );
          })()}

          <dl className="mt-4 flex items-stretch divide-x divide-white/10">
            {[
              { value: formatCount(user.followerCount || 0), label: 'Followers' },
              { value: formatCount(user.totalLikes || 0), label: 'Likes' },
              { value: String(user.reelCount || 0), label: 'Reels' },
            ].map((s) => (
              <div key={s.label} className="flex flex-col-reverse px-7">
                <dt className="text-tertiary text-[13px] leading-tight mt-0.5">{s.label}</dt>
                <dd className="font-display text-white text-[20px] font-bold leading-tight tabular-nums">{s.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* ─── Actions: one gold, the rest quiet ─── */}
        <div className="flex gap-2 mt-5">
          {liveStream ? (
            <Link href={`/stream/${liveStream.id}`} className="q-btn q-btn-live flex-1">
              Join live
            </Link>
          ) : null}
          <button onClick={handleFollow} className={`q-btn flex-1 ${following ? 'q-btn-quiet' : liveStream ? 'q-btn-quiet' : 'q-btn-gold'}`}>
            {following ? 'Following' : 'Follow'}
          </button>
          <button
            onClick={async () => {
              const token = localStorage.getItem('token');
              if (!token) { router.push('/auth/login'); return; }
              // Open the conversation with an EMPTY composer: never send
              // words the user didn't write.
              try {
                const res = await fetch(`${API_URL}/api/messages/open`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ recipientId: user.id }),
                });
                const data = await res.json();
                if (data.conversationId) router.push(`/messages/${data.conversationId}`);
                else router.push('/messages');
              } catch { router.push('/messages'); }
            }}
            className="q-btn q-btn-quiet flex-1"
          >
            Message
          </button>
          {giftable && (
            <button
              onClick={() => {
                if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
                if (liveStream) { router.push(`/stream/${liveStream.id}`); return; }
                setShowGift(true);
              }}
              aria-label={`Send a gift to ${user.displayName}`}
              className="q-btn q-btn-quiet !px-0 w-11 flex-shrink-0"
            >
              <Gift className="w-[18px] h-[18px] text-gold-300" strokeWidth={2} />
            </button>
          )}
          <ShareProfileButton
            username={user.username}
            displayName={user.displayName}
            iconClassName="w-[18px] h-[18px]"
            className="q-btn q-btn-quiet !px-0 w-11 flex-shrink-0"
          />
        </div>

        {/* Replays: a Plus shelf, one quiet line under the actions */}
        {user.isCreator && (
          viewerPlus ? (
            <Link href="/replays" className="mt-1 min-h-[44px] flex items-center justify-center gap-2 text-[14px] text-secondary no-select">
              <span className="text-gold-300"><ReplayGlyph size={14} /></span>
              <span><span className="text-white font-semibold">Replays</span> · last 14 days</span>
            </Link>
          ) : (
            <button onClick={() => openPlusPaywall('replay')} className="mt-1 w-full min-h-[44px] flex items-center justify-center gap-2 text-[14px] text-secondary no-select">
              <span className="text-gold-300"><ReplayGlyph size={14} /></span>
              <span><span className="text-white font-semibold">Replays</span> · with Plus</span>
            </button>
          )
        )}
      </div>

      <div className="max-w-[630px] mx-auto px-4 py-4">

        {/* ─── LIVE NOW: high-urgency banner ─── */}
        <AnimatePresence>
          {liveStream && (
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="mb-4">
              <Link href={`/stream/${liveStream.id}`}>
                <TiltCard intensity="subtle">
                  <div className="glass-couture !rounded-3xl border !border-live/30 p-4 relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-live/10 rounded-full blur-3xl pointer-events-none" />
                    <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-live/60 to-transparent pointer-events-none" />
                    <div className="flex items-center gap-3 relative">
                      <div className="w-14 h-14 rounded-2xl bg-live/15 border border-live/25 flex items-center justify-center flex-shrink-0">
                        <Radio className="w-7 h-7 text-live animate-pulse" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-live text-white animate-pulse">LIVE NOW</span>
                          <span className="text-tertiary text-xs">{liveStream.viewerCount || 0} watching</span>
                        </div>
                        <p className="text-white text-base font-bold tracking-tight leading-tight truncate">{liveStream.title}</p>
                      </div>
                      <motion.div whileTap={{ scale: 0.9 }} className="min-h-[44px] px-6 rounded-full bg-live text-white text-xs font-bold shadow-glow flex items-center">
                        Join
                      </motion.div>
                    </div>
                  </div>
                </TiltCard>
              </Link>
            </motion.div>
          )}
        </AnimatePresence>


        {/* ─── CREATOR BADGES ─── */}
        {user.isCreator && (
          <div className="flex items-center justify-center gap-2 mb-4 flex-wrap">
            {(user.followerCount || 0) >= 100 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full bg-brand-500/10 border border-brand-500/20 text-brand-400 text-[11px] font-bold">
                <TrendingUp className="w-3 h-3" /> Trending
              </span>
            )}
            {(user.totalLikes || 0) >= 500 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full bg-accent-amber/10 border border-accent-amber/25 text-accent-amber text-[11px] font-bold">
                <Star className="w-3 h-3" /> Top Creator
              </span>
            )}
            {(user.reelCount || 0) >= 10 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full bg-accent-cyan/10 border border-accent-cyan/25 text-accent-cyan text-[11px] font-bold">
                <Zap className="w-3 h-3" /> Active
              </span>
            )}
          </div>
        )}

        {/* Content leads; ONE membership card follows the grid. The old page
            stacked six monetization modules before a single reel — that reads
            as pressure, not curation, and buried the only real proof. */}

        {/* ─── GIFT WALL — public status for gifting, live or not ─── */}
        {giftable && (
          <GiftWall
            username={String(username)}
            creatorName={user.displayName}
            refreshKey={giftWallKey}
            onGift={() => {
              if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
              if (liveStream) { router.push(`/stream/${liveStream.id}`); return; }
              setShowGift(true);
            }}
          />
        )}

        {/* ─── Their posts elsewhere: imported and pasted links, newest first ─── */}
        {externalPosts.length > 0 && (
          <section className="px-4 mt-6 mb-6">
            <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">From their other pages</p>
            <div className="flex gap-3 overflow-x-auto pb-1 -mx-4 px-4 snap-x">
              {externalPosts.map((v) => (
                <a
                  key={v.id}
                  href={v.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-44 flex-shrink-0 snap-start"
                >
                  <div className="relative aspect-video rounded-xl overflow-hidden border border-white/10 bg-gradient-to-br from-gold-400/20 to-brand-500/10">
                    {v.thumbnailUrl ? (
                      <img src={v.thumbnailUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : (
                      <span className="absolute inset-0 flex items-center justify-center text-sm font-bold text-gold-300">{({ instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube' } as Record<string, string>)[v.platform] || v.platform}</span>
                    )}
                    <span className="absolute left-1.5 top-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-white">{v.platform}</span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-secondary line-clamp-2">{v.title}</p>
                </a>
              ))}
            </div>
          </section>
        )}

        {/* ─── CONTENT TABS: always renders ─── */}
        <div className="flex border-b border-white/[0.06]">
          <button
            onClick={() => setTab('reels')}
            className={`flex-1 min-h-[48px] py-3 text-xs font-bold flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
              tab === 'reels' ? 'border-brand-500 text-brand-400' : 'border-transparent text-tertiary'
            }`}
          >
            <Film className="w-4 h-4" /> Reels
          </button>
          <button
            onClick={() => setTab('posts')}
            className={`flex-1 min-h-[48px] py-3 text-xs font-bold flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
              tab === 'posts' ? 'border-brand-500 text-brand-400' : 'border-transparent text-tertiary'
            }`}
          >
            <Grid3X3 className="w-4 h-4" /> Posts
          </button>
        </div>

        {/* ─── CONTENT GRID: always renders with empty states ─── */}
        {tab === 'reels' && (
          reels.length > 0 ? (
            <div className="grid grid-cols-3 gap-0.5 mt-0.5">
              {reels.map((r: any) => (
                <Link key={r.id} href={`/reels/${r.id}`} className="relative aspect-[9/16] bg-white/5 overflow-hidden">
                  {r.muxPlaybackId ? (
                    <img src={`https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=240&height=426`} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  ) : r.thumbnailUrl ? (
                    <img src={r.thumbnailUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center"><Play className="w-5 h-5 text-white/10" /></div>
                  )}
                  <div className="absolute bottom-1 left-1 flex items-center gap-0.5 text-[11px] text-white font-semibold drop-shadow-sm">
                    <Play className="w-2.5 h-2.5 fill-white" /> {formatCount(r.viewsCount || 0)}
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="text-center py-16">
              <Film className="w-10 h-10 text-white/10 mx-auto mb-3" />
              <p className="text-secondary text-lg font-semibold">
                {user.isCreator ? `${user.displayName} just got here` : 'No reels yet'}
              </p>
              <p className="text-tertiary text-sm mt-1 max-w-[260px] mx-auto leading-relaxed">
                {user.isCreator
                  ? nextShow?.scheduledFor
                    ? 'Their first show is on the calendar above. Follow to get a ping the moment it starts.'
                    : 'Follow to get a ping the moment they go live.'
                  : 'Nothing posted yet.'}
              </p>
            </div>
          )
        )}

        {tab === 'posts' && (
          posts.length > 0 ? (
            <div className="grid grid-cols-3 gap-0.5 mt-0.5">
              {posts.map((p: any) => (
                <button key={p.id} type="button" onClick={() => setZoomSrc(p.imageUrl)} aria-label="View photo" className="relative block aspect-square bg-white/5 overflow-hidden">
                  <img src={p.imageUrl} alt="" loading="lazy" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          ) : (
            <div className="text-center py-16">
              <Grid3X3 className="w-10 h-10 text-white/10 mx-auto mb-3" />
              <p className="text-secondary text-lg font-semibold">No photos yet</p>
            </div>
          )
        )}

        {/* ─── THE membership card — one module, after the content ─── */}
        {user.isCreator && user.creatorProfile && !mySubscription && (
          <div className="mt-6 glass-couture p-4 relative overflow-hidden">
            <div className="absolute -top-8 -right-8 w-28 h-28 bg-accent-violet/10 rounded-full blur-3xl pointer-events-none" />
            <div className="relative">
              <VipValueCard
                onSubscribe={() => {
                  if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
                  setShowSubscribe(true);
                }}
                creatorName={user.displayName}
              />
              <button
                onClick={() => setShowTierCompare(true)}
                className="w-full mt-1 min-h-[44px] py-2 text-secondary text-[11px] font-medium tracking-wide hover:text-white transition-colors"
              >
                Compare all plans &rarr;
              </button>
              {/* Lane B4: a seat someone else sits in — priced from these tiers */}
              <Link
                href={`/gift/plus?tab=seat&creator=${user.creatorProfile.id}&for=${encodeURIComponent(String(username))}`}
                className="block w-full min-h-[44px] py-2 text-center text-tertiary text-[11px] font-medium"
              >
                Sponsor a seat for someone else
              </Link>
            </div>
          </div>
        )}

        {/* Active membership status (members see status, not pressure) */}
        {user.isCreator && mySubscription && (
          <div className="mt-6 flex items-center justify-between p-3.5 glass-couture !rounded-3xl">
            <div className="flex items-center gap-2.5">
              <VipBadge tier={(mySubscription.tier?.name || 'supporter').toLowerCase()} size="md" />
              <p className="text-accent-green/80 text-[11px] tracking-[0.18em] uppercase">Active membership</p>
            </div>
            <div className="flex items-center gap-2">
              {mySubscription.tier?.name !== 'INNER_CIRCLE' && (
                <motion.button whileTap={{ scale: 0.95 }} onClick={() => setShowSubscribe(true)} className="btn-couture min-h-[44px] !px-4 !py-2.5 text-[11px]">
                  Upgrade
                </motion.button>
              )}
              <motion.button whileTap={{ scale: 0.95 }} onClick={() => setShowSubscribe(true)} className="btn-couture-ghost min-h-[44px] !px-4 !py-2.5 text-[11px] font-bold">
                Manage
              </motion.button>
            </div>
          </div>
        )}

        {/* Lane B4: a member who already pays is the likeliest sponsor */}
        {user.isCreator && user.creatorProfile && mySubscription && (
          <Link
            href={`/gift/plus?tab=seat&creator=${user.creatorProfile.id}&for=${encodeURIComponent(String(username))}`}
            className="block w-full min-h-[44px] mt-2 py-2 text-center text-tertiary text-[11px] font-medium"
          >
            Sponsor a seat for someone else
          </Link>
        )}

        {/* Joined date: always renders */}
        <p className="text-tertiary text-[11px] text-center mt-8 mb-4">
          Joined {new Date(user.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
        </p>
      </div>

      {/* Off-stage gifting — the Gift circle finally does something */}
      {giftable && (
        <OffStageGiftSheet
          open={showGift}
          onClose={() => setShowGift(false)}
          creatorId={user.creatorProfile.id}
          creatorUserId={user.id}
          creatorName={user.displayName}
          creatorAvatarUrl={user.avatarUrl}
          surface="profile"
          isLive={!!liveStream}
          liveStreamId={liveStream?.id}
          onSent={() => setGiftWallKey(k => k + 1)}
        />
      )}

      {/* Subscription Sheet */}
      {user.isCreator && user.creatorProfile && (
        <>
          <SubscribeTierSheet
            creatorId={user.creatorProfile.id}
            creatorName={user.displayName}
            isOpen={showSubscribe}
            onClose={() => setShowSubscribe(false)}
            currentTierId={mySubscription?.tierId || null}
            currentSubStatus={mySubscription?.status || null}
            currentSubProvider={mySubscription?.provider || null}
            currentSubCancelAtPeriodEnd={mySubscription?.cancelAtPeriodEnd || false}
            currentSubPeriodEnd={mySubscription?.currentPeriodEnd || null}
          />
          <TierComparisonSheet
            open={showTierCompare}
            onClose={() => setShowTierCompare(false)}
            creatorId={user.creatorProfile.id}
            onSelectTier={() => {
              setShowTierCompare(false);
              setShowSubscribe(true);
            }}
          />
        </>
      )}
      <ImageLightbox src={zoomSrc} onClose={() => setZoomSrc(null)} />
    </Layout>
  );
}
