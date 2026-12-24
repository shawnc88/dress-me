import { personHue } from '@/lib/hue';
import { ImageLightbox } from '@/components/ui/ImageLightbox';
import { goSignIn } from '@/lib/signIn';
import { goBack } from '@/lib/back';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useState, useEffect } from 'react';
import { Layout } from '@/components/layout/Layout';
import { Film, Gift, Grid3X3, Loader2, MessageCircle, MoreHorizontal, Play, Radio, Star, TrendingUp, UserCheck, UserPlus, Zap } from 'lucide-react';
import Link from 'next/link';
import { SubscribeTierSheet } from '@/components/subscription/SubscribeTierSheet';
import { VipValueCard } from '@/components/monetization/VipValueCard';
import { TierComparisonSheet } from '@/components/monetization/TierComparisonSheet';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { LiveTag } from '@/components/ui/LiveTag';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { VipBadge } from '@/components/ui/VipBadge';
import { PrizeInspector } from '@/components/touch';
import { TiltCard } from '@/components/3d/couture/TiltCard';
import { ShareProfileButton, shareProfileUrl } from '@/components/ui/ShareProfileButton';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import GiftWall from '@/components/gift/GiftWall';
// Lane B4: the replay shelf entry under the show line.
import { openPlusPaywall, usePlus } from '@/lib/plus';
import { ReplayGlyph } from '@/components/plus/PlusGlyphs';
import { PastLivesGrid, type PastLive } from '@/components/creator/PastLivesGrid';
import { useReminder } from '@/hooks/useReminder';
import { authHeaders, fetchWithTimeout } from '@/utils/api';
import type { GetServerSideProps } from 'next';
import dynamic from 'next/dynamic';
import type { StoryGroup } from '@/features/stories/StoryViewer';

const StoryViewer = dynamic(() => import('@/features/stories/StoryViewer').then((m) => m.StoryViewer), { ssr: false });

// No ambient WebGL on this page — the hero is pure CSS (.profile-wash + .grain).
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
  const [openingChat, setOpeningChat] = useState(false);
  const [reels, setReels] = useState<any[]>([]);
  const [posts, setPosts] = useState<any[]>([]);
  const [liveStream, setLiveStream] = useState<any>(null);
  const [nextShow, setNextShow] = useState<any>(null);
  const [externalPosts, setExternalPosts] = useState<{ id: string; platform: string; url: string; title: string; thumbnailUrl: string | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  // Stories open from the photo, for as long as they last.
  const [stories, setStories] = useState<StoryGroup | null>(null);
  const [storyOpen, setStoryOpen] = useState(false);
  const creatorId = user?.creatorProfile?.id;
  useEffect(() => {
    setStories(null);
    if (!creatorId) return;
    let on = true;
    fetchWithTimeout(`${API_URL}/api/stories`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (on) setStories(d?.storyGroups?.find((g: StoryGroup) => g.creatorId === creatorId) ?? null); })
      .catch(() => {});
    return () => { on = false; };
  }, [creatorId]);
  const [error, setError] = useState('');
  const [following, setFollowing] = useState(false);
  const [pastLives, setPastLives] = useState<PastLive[]>([]);
  const [tab, setTab] = useState<'reels' | 'lives' | 'posts'>('reels');
  // Lane B4: drives the replays row's locked/unlocked face.
  const { plus: viewerPlus } = usePlus();
  // Staff can open every recording, however old.
  const [viewerIsStaff, setViewerIsStaff] = useState(false);
  useEffect(() => {
    try { setViewerIsStaff(JSON.parse(localStorage.getItem('user') || '{}')?.role === 'ADMIN'); } catch {}
  }, []);
  const [showGift, setShowGift] = useState(false);
  const [giftWallKey, setGiftWallKey] = useState(0);
  const reminder = useReminder(nextShow?.id);
  const [showReport, setShowReport] = useState(false);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [showSubscribe, setShowSubscribe] = useState(false);
  const [showTierCompare, setShowTierCompare] = useState(false);
  const [mySubscription, setMySubscription] = useState<any>(null);
  const [showMyBadge, setShowMyBadge] = useState(false);

  useEffect(() => {
    if (!username) return;

    // Redirect if viewing own profile
    try {
      const me = JSON.parse(localStorage.getItem('user') || '{}');
      if (me.username === username) { router.replace('/profile'); return; }
    } catch {}

    setLoading(true);
    setError('');
    setOffline(false);

    // Guard against a stale response landing after a fast A→B profile switch,
    // and bound the request so a cold backend can't hang the spinner forever.
    let cancelled = false;

    fetchWithTimeout(`${API_URL}/api/users/profile/${encodeURIComponent(String(username))}`, { headers: authHeaders() })
      .then(r => { if (r.status === 404) throw new Error('User not found'); if (!r.ok) { setOffline(true); throw new Error('Could not load profile'); } return r.json(); })
      .then(data => {
        if (cancelled) return;
        setUser(data.user);
        setReels(data.reels || []);
        setPosts(data.posts || []);
        const lives: PastLive[] = Array.isArray(data.pastLives) ? data.pastLives : [];
        setPastLives(lives);
        // Open on whatever they actually have, so a profile never starts empty.
        setTab((data.reels || []).length > 0 ? 'reels' : lives.length > 0 ? 'lives' : (data.posts || []).length > 0 ? 'posts' : 'reels');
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
      .catch(err => { if (!cancelled) { if (err?.message !== 'User not found') setOffline(true); setError(err?.message || 'Could not load profile'); } })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [username, router, attempt]);

  function handleFollow() {
    if (!user?.creatorProfile) return;
    const token = localStorage.getItem('token');
    if (!token) { goSignIn(); return; }
    setFollowing(prev => !prev);
    fetch(`${API_URL}/api/feed/follow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ creatorId: user.creatorProfile.id, follow: !following }),
    })
      // fetch resolves on 4xx/5xx — revert the optimistic toggle on those too
      .then(r => { if (!r.ok) throw new Error(`follow ${r.status}`); })
      .catch(() => setFollowing(prev => !prev));
  }

  const giftable = !!(user?.isCreator && user?.creatorProfile?.id && user?.creatorProfile?.isOnboarded !== false);

  // ─── Loading: the shape of the page, so nothing jumps when it lands ───
  if (loading) {
    return (
      <Layout>
        <ProfileHead og={og} />
        <div className="mx-auto max-w-[630px] px-4 pt-10" role="status" aria-label="Loading profile">
          <div className="mx-auto h-28 w-28 rounded-full bg-ink-900" />
          <div className="mx-auto mt-5 h-7 w-44 rounded-full bg-ink-900" />
          <div className="mx-auto mt-3 h-4 w-28 rounded-full bg-ink-900" />
          <div className="mx-auto mt-16 grid max-w-sm grid-cols-3 gap-2.5">
            {[0, 1, 2].map((i) => <div key={i} className="h-[66px] rounded-2xl bg-ink-900" />)}
          </div>
        </div>
      </Layout>
    );
  }

  // ─── Error ───
  if (error || !user) {
    return (
      <Layout>
        <Head><title>{offline ? 'Profile' : 'Not found'} - Be With Me</title></Head>
        <div className="mx-auto max-w-[630px] px-4 pt-6">
          {offline ? (
            <EmptyLine
              title="Can't load this profile."
              detail="Check your connection and try again."
              action={{ label: 'Try again', onClick: () => setAttempt((n) => n + 1) }}
            />
          ) : (
            <EmptyLine title="No one's here." detail="This account doesn't exist, or it was removed." action={{ label: 'Go back', onClick: () => goBack('/') }} />
          )}
        </div>
      </Layout>
    );
  }

  return (
    <Layout
      action={(
        <button
          type="button"
          onClick={() => {
            if (!localStorage.getItem('token')) { goSignIn(); return; }
            setShowReport(true);
          }}
          className="top-action"
          aria-label={`Report or block ${user.displayName}`}
        >
          <MoreHorizontal className="h-[22px] w-[22px]" strokeWidth={1.9} />
        </button>
      )}
    >
      <ProfileHead
        og={{
          displayName: user.displayName,
          username: user.username,
          bio: user.bio || null,
          avatarUrl: typeof user.avatarUrl === 'string' && user.avatarUrl.startsWith('http') ? user.avatarUrl : og?.avatarUrl || null,
        }}
      />

      {/* ─── HERO — colorful celebration canvas, pure CSS (no WebGL) ─── */}
      <div className="max-w-[630px] mx-auto">
        <div className="relative profile-wash profile-grain overflow-hidden pb-6">
          {/* Extra color washes — all CSS, decorative only */}
          <div className="absolute -top-14 -left-14 w-64 h-64 bg-[#FF6A3D]/[0.12] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -top-8 right-0 w-52 h-52 bg-[#7C5CFF]/[0.12] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute top-10 left-1/3 w-44 h-44 bg-[#22E0D6]/[0.10] rounded-full blur-3xl pointer-events-none" />
          {/* Multicolor hairline at the crest */}
          <div className="absolute top-0 left-0 right-0 h-px opacity-60 pointer-events-none" style={{ background: 'linear-gradient(100deg, #FFD98E 0%, #F5A83C 24%, #FF6A3D 50%, #E14FA0 76%, #7C5CFF 100%)' }} />

          {/* Before the content, so it fades the cover and not the buttons. */}
          <div className="absolute bottom-0 left-0 right-0 h-10 bg-gradient-to-t from-surface-dark to-transparent pointer-events-none" />

          <div className="relative px-4 pt-10 text-center">
            <div className="relative inline-block mb-4">
              <div className={`w-28 h-28 mx-auto ${
                liveStream
                  ? 'rounded-full p-[3px] bg-live'
                  : user.isCreator
                    ? 'profile-ring'
                    : 'rounded-full p-[2px] bg-gradient-to-br from-[#FF6A3D]/40 via-[#7C5CFF]/30 to-[#38D6FF]/40'
              }`}>
                <div className="w-full h-full rounded-full overflow-hidden bg-surface-dark">
                  {user.avatarUrl ? (
                    <button type="button" onClick={() => (stories ? setStoryOpen(true) : setZoomSrc(user.avatarUrl))} aria-label={stories ? `Watch ${user.displayName}'s story` : 'View profile photo'} className="block w-full h-full">
                      <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
                    </button>
                  ) : (
                    <div data-hue={personHue(user.username)} className="w-full h-full bg-hue-field flex items-center justify-center">
                      <span className="text-4xl font-extrabold text-white">{user.displayName.charAt(0)}</span>
                    </div>
                  )}
                </div>
              </div>
              {liveStream && (
                <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-live text-[13px] leading-[16.5px] font-bold text-[#fff] border-2 border-surface-dark">
                  Live
                </div>
              )}
            </div>

            <h1 className="font-display text-3xl font-[750] leading-[1.05] text-white mb-1 animate-rise opacity-0">{user.displayName}</h1>
            <p className="text-secondary text-sm mb-3 animate-rise opacity-0" style={{ animationDelay: '60ms' }}>@{user.username}{user.closed && <span className="text-live"> · Account closed, only owners see this</span>}</p>

            {/* Live / next-show status — the appointment-viewing hook, above everything */}
            {liveStream ? (
              <button
                onClick={() => router.push(`/stream/${liveStream.id}`)}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 mb-3 rounded-full bg-live/15 border border-live/45 animate-rise opacity-0"
                style={{ animationDelay: '80ms' }}
              >
                <span className="h-2 w-2 rounded-full bg-live-dot" />
                <span className="text-white text-[13px] font-bold">Live now. Join the room</span>
              </button>
            ) : user.isCreator ? (
              /* Off stage is the normal state — say so plainly, and keep the
                 appointment: back-at time + one tap for the reminder. */
              <div
                className="inline-flex items-center gap-1 min-h-[44px] px-1 mb-3 rounded-full bg-white/[0.04] border border-white/[0.10] animate-rise opacity-0"
                style={{ animationDelay: '80ms' }}
              >
                <span className="flex items-center gap-1.5 whitespace-nowrap pl-3 pr-1 text-[13px] font-semibold text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-white/30" aria-hidden />
                  Off stage
                </span>
                {nextShow?.scheduledFor ? (
                  <>
                    <button
                      onClick={() => router.push(`/class/${nextShow.id}`)}
                      className="min-h-[44px] whitespace-nowrap px-1 text-[13px] font-medium text-secondary"
                    >
                      &middot; back{' '}
                      {new Date(nextShow.scheduledFor).toLocaleDateString(undefined, { weekday: 'short' })}{' '}
                      {new Date(nextShow.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </button>
                    <button
                      onClick={reminder.toggle}
                      aria-pressed={reminder.mine}
                      aria-busy={reminder.busy || undefined}
                      className={`min-h-[44px] whitespace-nowrap px-3 ml-0.5 rounded-full text-[13px] font-bold transition-opacity duration-[90ms] active:opacity-60 ${
                        reminder.mine ? 'text-secondary' : 'text-gold-400'
                      }`}
                    >
                      {reminder.mine ? 'Reminder set' : 'Remind me'}
                    </button>
                  </>
                ) : (
                  <span className="pr-3 text-[13px] text-tertiary">&middot; follow for the next one</span>
                )}
              </div>
            ) : null}

            {/* Members get a shortcut to the whole replay library. Everyone else
                finds recent shows under the Lives tab. */}
            {user.isCreator && viewerPlus && (
                <Link
                  href="/replays"
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 mb-3 ml-1.5 rounded-full bg-white/[0.04] border border-white/[0.10] text-[13px] font-semibold text-secondary"
                >
                  <span className="text-gold-300"><ReplayGlyph size={14} /></span>
                  Replays
                  <span className="text-tertiary font-medium">· last 14 days</span>
                </Link>
            )}

            {user.bio ? (
              <p className="text-secondary text-sm max-w-xs mx-auto leading-relaxed mb-4 animate-rise opacity-0" style={{ animationDelay: '110ms' }}>{user.bio}</p>
            ) : (
              user.isCreator ? (
                <p className="text-secondary text-sm mb-4">New on Be With Me</p>
              ) : null
            )}

            {/* ─── Find them elsewhere: handles the creator added ─── */}
            {(() => {
              const sl = (user.creatorProfile?.socialLinks || {}) as Record<string, string>;
              const items = [
                sl.instagram && { label: 'Instagram', href: `https://www.instagram.com/${sl.instagram}` },
                sl.tiktok && { label: 'TikTok', href: `https://www.tiktok.com/@${sl.tiktok}` },
                sl.youtube && { label: 'YouTube', href: `https://www.youtube.com/@${sl.youtube}` },
              ].filter(Boolean) as { label: string; href: string }[];
              if (items.length === 0) return null;
              return (
                <div className="flex flex-wrap justify-center gap-2 mb-4">
                  {items.map((it) => (
                    <a
                      key={it.label}
                      href={it.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center min-h-[36px] px-3.5 rounded-full border border-hairline text-[13px] font-semibold text-primary"
                    >
                      {it.label}
                    </a>
                  ))}
                </div>
              );
            })()}

            {/* ─── STATS — glass tilt tiles ─── */}
            <div className="grid grid-cols-3 gap-2.5 mb-5 max-w-sm mx-auto">
              {[
                { value: formatCount(user.followerCount || 0), label: 'Followers' },
                { value: formatCount(user.totalLikes || 0), label: 'Likes' },
                { value: String(user.reelCount || 0), label: 'Reels' },
              ].map((s, i) => (
                <TiltCard key={s.label} intensity="subtle" disabled>
                  <div
                    className="rounded-2xl border border-hairline bg-ink-900 py-3 px-2 animate-rise opacity-0"
                    style={{ animationDelay: `${160 + i * 60}ms` }}
                  >
                    <p className="text-white text-xl font-bold tracking-tight leading-none">{s.value}</p>
                    <p className="text-tertiary text-[13px] leading-[16.5px] mt-1.5">{s.label}</p>
                  </div>
                </TiltCard>
              ))}
            </div>

            {/* ─── ACTION BUTTONS ─── */}
            <div className="flex items-center justify-center gap-2.5">
              <button
                onClick={handleFollow}
                className={`q-btn flex-1 max-w-[150px] !px-3 ${
                  following
                    ? 'q-btn-quiet'
                    : 'q-btn-gold'
                }`}
              >
                {following ? (
                  <span className="flex items-center justify-center gap-1.5"><UserCheck className="w-4 h-4" /> Following</span>
                ) : (
                  <span className="flex items-center justify-center gap-1.5"><UserPlus className="w-4 h-4" /> Follow</span>
                )}
              </button>
              <button
                disabled={openingChat}
                aria-busy={openingChat || undefined}
                onClick={async () => {
                  const token = localStorage.getItem('token');
                  if (!token) { goSignIn(); return; }
                  if (openingChat) return;
                  // Show the tap landed straight away; the chat opens when the
                  // server answers, and a slow answer falls back to the inbox.
                  setOpeningChat(true);
                  // Open the conversation with an EMPTY composer — never send
                  // words the user didn't write.
                  try {
                    const res = await fetchWithTimeout(`${API_URL}/api/messages/open`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ recipientId: user.id }),
                    }, 8000);
                    const data = await res.json();
                    if (data.conversationId) await router.push(`/messages/${data.conversationId}`);
                    else await router.push('/messages');
                  } catch { await router.push('/messages'); }
                  finally { setOpeningChat(false); }
                }}
                className="q-btn q-btn-quiet flex-1 max-w-[150px] !px-3"
              >
                {openingChat
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <MessageCircle className="w-4 h-4" />} Message
              </button>
              {giftable && (
                <button
                  onClick={() => {
                    if (!localStorage.getItem('token')) { goSignIn(); return; }
                    if (liveStream) { router.push(`/stream/${liveStream.id}`); return; }
                    setShowGift(true);
                  }}
                  aria-label={`Send a gift to ${user.displayName}`}
                  className="w-11 h-11 rounded-full bg-ink-800 text-primary flex items-center justify-center flex-shrink-0"
                >
                  <Gift className="w-5 h-5" />
                </button>
              )}
              <ShareProfileButton
                username={user.username}
                displayName={user.displayName}
                className="w-11 h-11 rounded-full bg-ink-800 flex items-center justify-center flex-shrink-0 text-primary"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-[630px] mx-auto px-4 py-4">

        {/* ─── Live now ─── */}
        {liveStream && (
          <Link href={`/stream/${liveStream.id}`} className="mb-4 flex items-center gap-3 rounded-[20px] border border-hairline bg-ink-900 p-4 transition-opacity duration-[90ms] active:opacity-60">
            <span className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-ink-800">
              <Radio aria-hidden className="h-7 w-7 text-live-dot" strokeWidth={1.9} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="mb-1 flex items-center gap-2">
                <LiveTag />
                {liveStream.viewerCount > 0 && <span className="text-[13px] leading-4 text-secondary">{liveStream.viewerCount} watching</span>}
              </span>
              <span className="t-name block truncate">{liveStream.title}</span>
            </span>
            <span className="q-btn q-btn-quiet">Join</span>
          </Link>
        )}

        {/* ─── CREATOR BADGES ─── */}
        {user.isCreator && (
          <div className="flex items-center justify-center gap-2 mb-4 flex-wrap">
            {(user.followerCount || 0) >= 100 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full border border-hairline text-secondary text-[13px] leading-[16.5px] font-semibold">
                <TrendingUp className="w-3 h-3" /> Trending
              </span>
            )}
            {(user.totalLikes || 0) >= 500 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full border border-hairline text-secondary text-[13px] leading-[16.5px] font-semibold">
                <Star className="w-3 h-3" /> Top creator
              </span>
            )}
            {(user.reelCount || 0) >= 10 && (
              <span className="flex items-center gap-1 px-3 py-1 rounded-full border border-hairline text-secondary text-[13px] leading-[16.5px] font-semibold">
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
              if (!localStorage.getItem('token')) { goSignIn(); return; }
              if (liveStream) { router.push(`/stream/${liveStream.id}`); return; }
              setShowGift(true);
            }}
          />
        )}

        {/* ─── Their posts elsewhere: imported and pasted links, newest first ─── */}
        {externalPosts.length > 0 && (
          <section className="px-4 mt-6 mb-6">
            <p className="text-[13px] leading-[16.5px] text-tertiary mb-2.5 px-1">From their other pages</p>
            <div className="flex gap-3 overflow-x-auto pb-1 -mx-4 px-4 snap-x">
              {externalPosts.map((v) => (
                <a
                  key={v.id}
                  href={v.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-44 flex-shrink-0 snap-start"
                >
                  <div className="relative aspect-video rounded-xl overflow-hidden border border-white/10 bg-ink-900">
                    {v.thumbnailUrl ? (
                      <img src={v.thumbnailUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : (
                      <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-secondary">{({ instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube' } as Record<string, string>)[v.platform] || v.platform}</span>
                    )}
                    <span className="absolute left-1.5 top-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[13px] leading-[16.5px] font-semibold text-[#fff]">{({ instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube' } as Record<string, string>)[v.platform] || v.platform}</span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-secondary line-clamp-2">{v.title}</p>
                </a>
              ))}
            </div>
          </section>
        )}

        {/* ─── CONTENT TABS: always renders ─── */}
        <div className="flex border-b border-hairline">
          <button
            onClick={() => setTab('reels')}
            className={`flex-1 min-h-[48px] py-3 text-[13px] leading-4 font-semibold flex items-center justify-center gap-1.5 border-b-2 ${
              tab === 'reels' ? 'border-[#fff] text-primary' : 'border-transparent text-tertiary'
            }`}
          >
            <Film className="w-4 h-4" /> Reels
          </button>
          {user.isCreator && (
            <button
              onClick={() => setTab('lives')}
              className={`flex-1 min-h-[48px] py-3 text-[13px] leading-4 font-semibold flex items-center justify-center gap-1.5 border-b-2 ${
                tab === 'lives' ? 'border-[#fff] text-primary' : 'border-transparent text-tertiary'
              }`}
            >
              <Radio className="w-4 h-4" /> Lives
            </button>
          )}
          <button
            onClick={() => setTab('posts')}
            className={`flex-1 min-h-[48px] py-3 text-[13px] leading-4 font-semibold flex items-center justify-center gap-1.5 border-b-2 ${
              tab === 'posts' ? 'border-[#fff] text-primary' : 'border-transparent text-tertiary'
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
                    <div className="w-full h-full flex items-center justify-center"><Play className="w-5 h-5 text-tertiary" /></div>
                  )}
                  <div className="absolute bottom-1 left-1 flex items-center gap-0.5 text-[13px] leading-[16.5px] text-[#fff] font-semibold">
                    <Play className="w-2.5 h-2.5 fill-white" /> {formatCount(r.viewsCount || 0)}
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="text-center py-16">
              <Film className="w-10 h-10 mx-auto mb-3 text-ink-600" strokeWidth={1.9} />
              <p className="text-secondary text-lg font-semibold">
                No reels yet
              </p>
              <p className="text-tertiary text-sm mt-1 max-w-[260px] mx-auto leading-relaxed">
                {user.isCreator
                  ? nextShow?.scheduledFor
                    ? 'Their next show is above. Follow and we will tell you when it starts.'
                    : 'Follow and we will tell you when they go live.'
                  : 'Nothing posted yet.'}
              </p>
            </div>
          )
        )}

        {tab === 'lives' && (
          pastLives.length > 0 ? (
            <PastLivesGrid lives={pastLives} unlocked={viewerPlus || viewerIsStaff} />
          ) : (
            <div className="text-center py-16">
              <Radio className="w-10 h-10 mx-auto mb-3 text-ink-600" strokeWidth={1.9} />
              <p className="text-secondary text-lg font-semibold">No past lives yet</p>
              <p className="text-tertiary text-sm mt-1 max-w-[260px] mx-auto leading-relaxed">
                When {user.displayName} goes live, the recording stays here.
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
              <Grid3X3 className="w-10 h-10 mx-auto mb-3 text-ink-600" strokeWidth={1.9} />
              <p className="text-secondary text-lg font-semibold">No photos yet</p>
            </div>
          )
        )}

        {/* ─── THE membership card — one module, after the content ─── */}
        {user.isCreator && user.creatorProfile && !mySubscription && (
          <div className="mt-6 rounded-[24px] border border-hairline bg-ink-900 p-4">
            <div className="relative">
              <VipValueCard
                onSubscribe={() => {
                  if (!localStorage.getItem('token')) { goSignIn(); return; }
                  setShowSubscribe(true);
                }}
                creatorName={user.displayName}
                creatorId={user.creatorProfile.id}
              />
              <button
                onClick={() => setShowTierCompare(true)}
                className="w-full mt-1 min-h-[44px] py-2 text-secondary text-[13px] leading-[16.5px] font-semibold"
              >
                Compare all plans
              </button>
              {/* Lane B4: a seat someone else sits in — priced from these tiers */}
              <Link
                href={`/gift/plus?tab=seat&creator=${user.creatorProfile.id}&for=${encodeURIComponent(String(username))}`}
                className="block w-full min-h-[44px] py-2 text-center text-tertiary text-[13px] leading-[16.5px] font-medium"
              >
                Sponsor a seat for someone else
              </Link>
            </div>
          </div>
        )}

        {/* Active membership status (members see status, not pressure) */}
        {user.isCreator && mySubscription && (
          <div className="mt-6 flex items-center justify-between p-3.5 rounded-[20px] border border-hairline bg-ink-900">
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={() => setShowMyBadge(true)} aria-haspopup="dialog" aria-label="Look at your membership badge" className="-my-2.5 flex py-2.5 active:opacity-60">
                <VipBadge tier={(mySubscription.tier?.name || 'supporter').toLowerCase()} size="md" />
              </button>
              <p className="text-secondary text-[13px] leading-[16.5px]">Active membership</p>
            </div>
            <div className="flex items-center gap-2">
              {mySubscription.tier?.name !== 'INNER_CIRCLE' && (
                <button onClick={() => setShowSubscribe(true)} className="q-btn q-btn-quiet !px-4">
                  Upgrade
                </button>
              )}
              <button onClick={() => setShowSubscribe(true)} className="q-btn q-btn-quiet !px-4">
                Manage
              </button>
            </div>
          </div>
        )}

        {/* Lane B4: a member who already pays is the likeliest sponsor */}
        {user.isCreator && user.creatorProfile && mySubscription && (
          <Link
            href={`/gift/plus?tab=seat&creator=${user.creatorProfile.id}&for=${encodeURIComponent(String(username))}`}
            className="block w-full min-h-[44px] mt-2 py-2 text-center text-tertiary text-[13px] leading-[16.5px] font-medium"
          >
            Sponsor a seat for someone else
          </Link>
        )}

        {/* Joined date: always renders */}
        <p className="text-tertiary text-[13px] leading-[16.5px] text-center mt-8 mb-4">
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
          creatorName={user.displayName} creatorUsername={user.username}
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
      <ReportSheet
        open={showReport}
        onClose={() => setShowReport(false)}
        targetUserId={user.id}
        targetCreatorId={user.creatorProfile?.id}
        targetName={user.username}
        onBlocked={() => router.replace('/')}
      />
      {storyOpen && stories && <StoryViewer groups={[stories]} initialIndex={0} onClose={() => setStoryOpen(false)} />}
      {showMyBadge && mySubscription && (
        <PrizeInspector
          open
          onClose={() => setShowMyBadge(false)}
          item={{ kind: 'badge', badge: ({ inner_circle: 'inner_circle', elite: 'elite', vip: 'vip' } as const)[String(mySubscription.tier?.name).toLowerCase()] ?? 'supporter' }}
          facts={[
            { label: 'Membership with', value: user.displayName },
            ...(mySubscription.startedAt ? [{ label: 'Since', value: new Date(mySubscription.startedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) }] : []),
            ...(mySubscription.currentPeriodEnd ? [{ label: mySubscription.cancelAtPeriodEnd ? 'Ends' : 'Renews', value: new Date(mySubscription.currentPeriodEnd).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) }] : []),
          ]}
        />
      )}
      <ImageLightbox src={zoomSrc} onClose={() => setZoomSrc(null)} />
    </Layout>
  );
}
