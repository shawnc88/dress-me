import { personHue } from '@/lib/hue';
import { SetupPill } from '@/components/guide/SetupPill';
import { ImageLightbox } from '@/components/ui/ImageLightbox';
import { PastLivesGrid, type PastLive } from '@/components/creator/PastLivesGrid';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useState, useRef, FormEvent, ChangeEvent } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { Layout } from '@/components/layout/Layout';
import {
  Camera, Loader2, FileText, Shield, ChevronRight,
  BarChart3, Video, Gift, Settings, LogOut, Bell, BellOff, Coins, Pencil,
} from 'lucide-react';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { NotificationBell } from '@/components/ui/NotificationBell';
import { ShareProfileButton } from '@/components/ui/ShareProfileButton';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { PlusCard } from '@/components/plus/PlusCard';
import { fetchWithTimeout } from '@/utils/api';
import { CURRENCY } from '@/lib/currency';
import { useAuthStore } from '@/store/authStore';

// No ambient WebGL on this page — the hero is pure CSS (.profile-wash + .grain).
// 3D is reserved for live gift/entrance moments via the Live Effects Engine.

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface UserProfile {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string | null;
  role: string;
  threadBalance: number;
  createdAt: string;
}

export default function Profile() {
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [showBuyCoins, setShowBuyCoins] = useState(false);
  const [form, setForm] = useState({ displayName: '', bio: '' });
  const [links, setLinks] = useState({ instagram: '', tiktok: '', youtube: '' });
  const [linkedPosts, setLinkedPosts] = useState<{ id: string; platform: string; title: string; url: string }[]>([]);
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteMsg, setPasteMsg] = useState('');
  const [pasting, setPasting] = useState(false);

  async function addLinkedPost() {
    if (!pasteUrl.trim() || pasting) return;
    setPasting(true);
    setPasteMsg('');
    try {
      const res = await fetch(`${API_URL}/api/users/me/links`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: pasteUrl.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message || 'Could not add that link.');
      setLinkedPosts((p) => [data.post, ...p]);
      setPasteUrl('');
      setPasteMsg('Added to your profile.');
    } catch (err: any) {
      setPasteMsg(err.message || 'Could not add that link.');
    }
    setPasting(false);
  }

  async function removeLinkedPost(id: string) {
    const res = await fetch(`${API_URL}/api/users/me/links/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    }).catch(() => null);
    if (res?.ok) setLinkedPosts((p) => p.filter((x) => x.id !== id));
  }
  const [posts, setPosts] = useState<any[]>([]);
  const [reels, setReels] = useState<any[]>([]);
  const [pastLives, setPastLives] = useState<PastLive[]>([]);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const { isSupported: pushSupported, isSubscribed: pushSubscribed, subscribe: pushSubscribe, unsubscribe: pushUnsubscribe } = usePushNotifications();

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }

    // Paint instantly from the cached user so the profile never sits on a
    // spinner while a cold backend spins up (the "profile switch buffers" bug).
    try {
      const cached = localStorage.getItem('user');
      if (cached) {
        const u = JSON.parse(cached);
        setUser(u);
        setForm({ displayName: u.displayName || '', bio: u.bio || '' });
        setLoading(false);
      }
    } catch {}

    // Refresh identity in the background (timeout-bounded so it can't hang).
    fetchWithTimeout(`${API_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => {
        if (res.status === 401 || res.status === 403) { router.push('/auth/login'); return null; }
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (!data?.user) return;
        setUser(data.user);
        setForm({ displayName: data.user.displayName, bio: data.user.bio || '' });
        // Keep the store + nav-chrome snapshot fresh (avatar/name/balance).
        useAuthStore.getState().setUser(data.user);
      })
      .catch(() => { /* transient/offline — keep cached view, do NOT log out */ })
      .finally(() => setLoading(false));

  }, [router]);

  // My own posts, loaded on their own so they never block first paint.
  const myId = user?.id;
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!myId || !token) return;
    fetchWithTimeout(`${API_URL}/api/posts?limit=30&userId=${encodeURIComponent(myId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.json() : { posts: [] }))
      .then((data) => setPosts(data.posts || []))
      .catch(() => {});
  }, [myId]);

  async function handleAvatarUpload(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f || f.size > 5 * 1024 * 1024) return;
    setAvatarUploading(true);
    try {
      const token = localStorage.getItem('token');
      const formData = new FormData();
      formData.append('avatar', f);
      const res = await fetch(`${API_URL}/api/users/avatar`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
        // Merge the new avatar into the store user (the response may be a
        // partial shape) — setUser also rewrites the snapshot.
        const current = useAuthStore.getState().user;
        if (current) {
          useAuthStore.getState().setUser({ ...current, avatarUrl: data.user.avatarUrl });
        }
      }
    } catch {} finally {
      setAvatarUploading(false);
    }
  }

  // Prefill the creator's saved handles (they live on the creator profile,
  // which the identity endpoint does not return).
  const myUsername = user?.username;
  useEffect(() => {
    if (!myUsername) return;
    fetch(`${API_URL}/api/users/profile/${encodeURIComponent(myUsername)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const sl = d?.user?.creatorProfile?.socialLinks;
        if (sl) setLinks({ instagram: sl.instagram || '', tiktok: sl.tiktok || '', youtube: sl.youtube || '' });
        if (Array.isArray(d?.externalPosts)) setLinkedPosts(d.externalPosts);
        if (Array.isArray(d?.reels)) setReels(d.reels);
        if (Array.isArray(d?.pastLives)) setPastLives(d.pastLives);
      })
      .catch(() => {});
  }, [myUsername]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_URL}/api/users/me`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(isCreator ? { ...form, socialLinks: links } : form),
      });
      if (!res.ok) throw new Error('Failed');
      const data = await res.json();
      setUser(data.user);
      // Merge edits into the store user — setUser also rewrites the snapshot.
      const current = useAuthStore.getState().user;
      if (current) {
        useAuthStore.getState().setUser({ ...current, ...data.user });
      }
      setEditing(false);
    } catch {
      setMessage("Your changes didn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  // The form opens below the fold: bring it up, and tell a screen reader it is there.
  const formHead = useRef<HTMLHeadingElement>(null);
  function showForm() {
    formHead.current?.focus({ preventScroll: true });
    formHead.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function logout() {
    // Full reset: clears token + snapshot, disconnects the shared socket.
    useAuthStore.getState().logout();
    router.push('/');
  }

  if (loading || !user) {
    return (
      <Layout>
        <div className="mx-auto max-w-[630px] px-4 pt-[136px]" role="status" aria-label="Loading your profile">
          <div className="flex items-end gap-4">
            <div className="h-24 w-24 flex-none rounded-full bg-ink-900" />
            <div className="pb-2">
              <div className="h-7 w-44 rounded-full bg-ink-900" />
              <div className="mt-3 h-4 w-28 rounded-full bg-ink-900" />
            </div>
          </div>
          <div className="mt-6 h-[74px] rounded-[24px] bg-ink-900" />
        </div>
      </Layout>
    );
  }

  const isCreator = user.role === 'CREATOR' || user.role === 'ADMIN';
  // One gold button at a time: while editing, Save has it.
  const goldAction = editing ? 'q-btn-quiet' : 'q-btn-gold';

  return (
    <Layout
      action={(
        <>
          <NotificationBell />
          <Link href="/settings" className="top-action" aria-label="Settings">
            <Settings className="h-[22px] w-[22px]" strokeWidth={1.9} />
          </Link>
        </>
      )}
    >
      <Head>
        <title>{user.displayName} - Be With Me</title>
      </Head>

      <div className="max-w-[630px] mx-auto">
        {/* ─── Hero — colorful celebration canvas, pure CSS (no WebGL) ─── */}
        <div className="relative h-48 profile-wash profile-grain overflow-hidden">
          {/* Extra color washes — all CSS, decorative only */}
          <div className="absolute -top-10 -left-12 w-56 h-56 bg-[#FF6A3D]/[0.14] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -top-6 right-4 w-48 h-48 bg-[#7C5CFF]/[0.14] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute top-8 right-24 w-40 h-40 bg-[#22E0D6]/[0.10] rounded-full blur-3xl pointer-events-none" />
          {/* Multicolor hairline at the crest */}
          <div className="absolute top-0 left-0 right-0 h-px opacity-60 pointer-events-none" style={{ background: 'linear-gradient(100deg, #FFD98E 0%, #F5A83C 24%, #FF6A3D 50%, #E14FA0 76%, #7C5CFF 100%)' }} />
          <div className="absolute bottom-0 left-0 right-0 h-20 bg-gradient-to-t from-surface-dark to-transparent pointer-events-none" />
          <SetupPill />
        </div>

        {/* ─── Avatar + Info ─── */}
        <div className="px-4 -mt-14 relative z-10">
          <div className="flex items-end gap-4 mb-4">
            {/* Avatar in a vibrant multicolor frame */}
            <button
              onClick={() => avatarInputRef.current?.click()}
              disabled={avatarUploading}
              data-guide="profile-photo"
              aria-label="Change your profile photo"
              className="relative flex-shrink-0"
            >
              <div className={`w-24 h-24 ${isCreator ? 'profile-ring' : 'rounded-full p-[2px] bg-gradient-to-br from-[#FF6A3D]/50 via-[#7C5CFF]/30 to-[#38D6FF]/40'}`}>
                <div className="w-full h-full rounded-full bg-surface-dark overflow-hidden flex items-center justify-center">
                  {avatarUploading ? (
                    <Loader2 className="w-8 h-8 animate-spin text-brand-400" />
                  ) : user.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span data-hue={personHue(user.username)} className="flex h-full w-full items-center justify-center bg-hue-field text-3xl font-extrabold text-white">
                      {user.displayName.charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
              </div>
              <div className="absolute bottom-1 right-1 w-7 h-7 rounded-full bg-ink-800 border-2 border-surface-dark flex items-center justify-center">
                <Camera className="w-3.5 h-3.5 text-white" />
              </div>
            </button>
            <input ref={avatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarUpload} className="hidden" />

            {/* Name + username — bold, universal voice */}
            <div className="pb-1 min-w-0 animate-rise opacity-0">
              <h1 className="font-display text-3xl font-[750] leading-[1.05] text-white truncate">{user.displayName}</h1>
              <p className="text-tertiary text-sm mt-1">@{user.username}</p>
            </div>
          </div>

          {/* Bio */}
          {user.bio && (
            <p className="text-tertiary text-sm mb-5 leading-relaxed animate-rise opacity-0" style={{ animationDelay: '80ms' }}>{user.bio}</p>
          )}

          {/* Thread balance + Buy */}
          <div className="mb-4">
            <div className="rounded-4xl bg-ink-900 border border-hairline flex items-center justify-between gap-3 px-4 py-3.5 animate-rise opacity-0" style={{ animationDelay: '140ms' }}>
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="w-9 h-9 flex-none rounded-full bg-ink-800 flex items-center justify-center">
                  <Coins className="w-4 h-4 text-gold-400" />
                </span>
                <div>
                  <span className={`${user.threadBalance > 9_999_999 ? 'text-lg' : user.threadBalance > 99_999 ? 'text-xl' : 'text-2xl'} font-[750] leading-none text-white`}>{user.threadBalance.toLocaleString()}</span>
                  <span className="text-tertiary text-[13px] leading-4 ml-1.5">{user.threadBalance === 1 ? CURRENCY.one : CURRENCY.many}</span>
                </div>
              </div>
              <button
                onClick={() => setShowBuyCoins(true)}
                className="q-btn q-btn-quiet flex-none whitespace-nowrap !px-5 !text-[13px]"
              >
                Buy {CURRENCY.many}
              </button>
            </div>

            {/* Plus — the membership card sits directly under the money row,
                its natural neighbour. Renders the member hub, the one-line
                join card, or nothing at all (not on sale / iOS pre-approval). */}
            <PlusCard className="mt-2.5" />
          </div>

          {/* Stats — glass tilt tiles */}
          <div className="grid grid-cols-2 gap-2.5 mb-5">
            <StatTile label="Role" value={user.role.charAt(0) + user.role.slice(1).toLowerCase()} delay={200} />
            <StatTile label="Joined" value={new Date(user.createdAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })} delay={260} />
          </div>

          {/* Action buttons */}
          <div className="mb-6 flex gap-3">
            <button
              onClick={() => (editing ? showForm() : setEditing(true))}
              className="flex-1 min-h-[48px] px-4 py-3 rounded-full bg-ink-800 text-primary text-sm font-semibold transition-opacity duration-[90ms] active:opacity-60 flex items-center justify-center gap-2"
            >
              <Pencil className="w-4 h-4" />
              Edit profile
            </button>
            {isCreator ? (
              <Link
                href="/dashboard/go-live"
                className={`q-btn flex-1 !min-h-[48px] !whitespace-normal !px-4 !text-[14px] ${goldAction}`}
              >
                <Video className="w-4 h-4" />
                Go live
              </Link>
            ) : (
              <Link
                href="/become-creator"
                className={`q-btn flex-1 !min-h-[48px] !whitespace-normal !px-4 !py-3 text-center !text-[14px] ${goldAction}`}
              >
                Become a creator
              </Link>
            )}
            <ShareProfileButton
              username={user.username}
              displayName={user.displayName}
              iconClassName="w-4 h-4"
              className="min-h-[48px] min-w-[48px] px-3 rounded-full bg-ink-800 text-primary flex items-center justify-center"
            />
          </div>
        </div>

        {/* ─── Edit Form (collapsible) ─── */}
        {editing && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            onAnimationComplete={showForm}
            exit={{ height: 0, opacity: 0 }}
            className="px-4 mb-6"
          >
            <form
              onSubmit={handleSubmit}
              className="rounded-4xl bg-ink-900 border border-hairline p-6 space-y-4"
            >
              <h2 ref={formHead} tabIndex={-1} className="scroll-mt-[84px] text-lg font-[750] text-white outline-none">Edit profile</h2>

              {message && <p role="alert" className="text-body text-live">{message}</p>}

              <div>
                <label htmlFor="edit-name" className="block text-label text-secondary mb-2">Name</label>
                <input
                  id="edit-name"
                  type="text"
                  autoComplete="name"
                  value={form.displayName}
                  onChange={(e) => setForm((p) => ({ ...p, displayName: e.target.value }))}
                  required
                  className="input-field !bg-ink-950"
                />
              </div>

              <div>
                <label htmlFor="edit-bio" className="block text-label text-secondary mb-2">Bio</label>
                <textarea
                  id="edit-bio"
                  value={form.bio}
                  onChange={(e) => setForm((p) => ({ ...p, bio: e.target.value }))}
                  rows={3}
                  maxLength={500}
                  className="input-field resize-none !bg-ink-950"
                  placeholder="What you do, and when"
                />
                <p className="text-[13px] text-secondary mt-1.5 text-right tabular-nums">{form.bio.length}/500</p>
              </div>

              {isCreator && (
                <div>
                  <p className="block text-label text-secondary mb-2">Your other pages</p>
                  <p className="text-[13px] leading-4 text-tertiary mb-2.5">Shown on your profile so fans can find you everywhere. Just the username.</p>
                  <div className="space-y-2">
                    {([
                      ['instagram', 'Instagram username'],
                      ['tiktok', 'TikTok username'],
                      ['youtube', 'YouTube handle'],
                    ] as const).map(([key, placeholder]) => (
                      <input
                        key={key}
                        type="text"
                        inputMode="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        value={links[key]}
                        onChange={(e) => setLinks((p) => ({ ...p, [key]: e.target.value }))}
                        maxLength={60}
                        placeholder={placeholder}
                        aria-label={placeholder}
                        className="input-field !bg-ink-950"
                      />
                    ))}
                  </div>
                  <p className="text-[13px] leading-4 text-tertiary mt-2">Add your YouTube handle and your newest videos show up on your profile by themselves.</p>

                  <label htmlFor="edit-link" className="block text-label text-secondary mt-5 mb-2">Add a post by link</label>
                  <p className="text-[13px] leading-4 text-tertiary mb-2.5">Paste a link to one of your Instagram, TikTok or YouTube posts.</p>
                  <div className="flex gap-2">
                    <input
                      id="edit-link"
                      type="url"
                      inputMode="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      value={pasteUrl}
                      onChange={(e) => setPasteUrl(e.target.value)}
                      placeholder="https://"
                      className="input-field min-w-0 flex-1 !bg-ink-950"
                    />
                    <button
                      type="button"
                      onClick={addLinkedPost}
                      disabled={pasting || !pasteUrl.trim()}
                      className="q-btn q-btn-quiet !min-h-[48px]"
                    >
                      {pasting ? 'Adding' : 'Add'}
                    </button>
                  </div>
                  {pasteMsg && <p role="status" className="text-[13px] leading-4 text-secondary mt-2">{pasteMsg}</p>}
                  {linkedPosts.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {linkedPosts.map((lp) => (
                        <li key={lp.id} className="flex items-center gap-2 rounded-xl bg-ink-950 pl-3 pr-1 min-h-[44px]">
                          <span className="text-[13px] leading-[16.5px] font-semibold text-secondary flex-shrink-0">{({ instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube' } as Record<string, string>)[lp.platform] || lp.platform}</span>
                          <span className="text-[13px] text-secondary truncate flex-1">{lp.title}</span>
                          <button
                            type="button"
                            onClick={() => removeLinkedPost(lp.id)}
                            aria-label={`Remove ${lp.title}`}
                            className="min-w-[44px] min-h-[44px] px-2 text-secondary text-sm"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="flex-1 min-h-[48px] px-4 py-3 rounded-full bg-ink-800 text-primary text-sm font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  aria-busy={saving || undefined}
                  className="q-btn q-btn-gold flex-[2] !min-h-[48px]"
                >
                  {saving ? 'Saving' : 'Save'}
                </button>
              </div>
            </form>
          </motion.div>
        )}

        {/* ─── Menu Items ─── */}
        <div className="px-4 space-y-2 mb-6">
          {isCreator && (
            <>
              <MenuItem href="/dashboard" icon={<Video className="w-5 h-5" />} label="Creator dashboard" />
              <MenuItem href="/dashboard/analytics" icon={<BarChart3 className="w-5 h-5" />} label="Analytics" />
            </>
          )}
          <MenuItem href="/giveaways" icon={<Gift className="w-5 h-5" />} label="Giveaways" />
        </div>

        {/* ─── My reels: the same tiles a visitor sees on my public page ─── */}
        {reels.length > 0 && (
          <div className="px-4 mb-6">
            <p className="text-[13px] leading-[16.5px] text-tertiary mb-2.5 px-1">Reels</p>
            <div className="grid grid-cols-3 gap-0.5 rounded-4xl overflow-hidden">
              {reels.map((r: any) => (
                <Link key={r.id} href={`/reels/${r.id}`} aria-label="Watch reel" className="relative block aspect-[9/16] bg-charcoal overflow-hidden">
                  {r.muxPlaybackId ? (
                    <img src={`https://image.mux.com/${r.muxPlaybackId}/thumbnail.jpg?time=2&width=240&height=426`} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  ) : r.thumbnailUrl ? (
                    <img src={r.thumbnailUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  ) : null}
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* ─── My past lives: every recording, nothing locked for the owner ─── */}
        {pastLives.length > 0 && (
          <div className="px-4 mb-6">
            <p className="text-[13px] leading-[16.5px] text-tertiary mb-2.5 px-1">Past lives</p>
            <PastLivesGrid lives={pastLives} unlocked className="grid grid-cols-3 gap-0.5 rounded-4xl overflow-hidden" />
          </div>
        )}

        {/* ─── Content Grid ─── */}
        {posts.length > 0 && (
          <div className="px-4 mb-6">
            <p className="text-[13px] leading-[16.5px] text-tertiary mb-2.5 px-1">Posts</p>
            <div className="grid grid-cols-3 gap-0.5 rounded-4xl overflow-hidden">
              {posts.map((post: any) => (
                <button key={post.id} type="button" onClick={() => setZoomSrc(post.imageUrl)} aria-label="View photo" className="block aspect-square bg-charcoal overflow-hidden">
                  <img
                    src={post.imageUrl}
                    alt=""
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ─── Legal ─── */}
        <div className="px-4 mb-6">
          <p className="text-[13px] leading-[16.5px] text-tertiary mb-2.5 px-1">Legal</p>
          <div className="rounded-4xl bg-ink-900 border border-hairline overflow-hidden divide-y divide-[var(--border-hairline)]">
            <PolicyLink href="/terms" icon={<FileText className="w-4 h-4" />} label="Terms of service" />
            <PolicyLink href="/privacy" icon={<Shield className="w-4 h-4" />} label="Privacy policy" />
            <PolicyLink href="/safety" icon={<Shield className="w-4 h-4" />} label="Content policy" />
            <PolicyLink href="/giveaway-rules" icon={<FileText className="w-4 h-4" />} label="Giveaway rules" />
          </div>
        </div>

        {/* ─── Push Notifications ─── */}
        {pushSupported && (
          <div className="px-4 mb-6">
            <button
              onClick={() => pushSubscribed ? pushUnsubscribe() : pushSubscribe()}
              role="switch"
              aria-checked={pushSubscribed}
              className="w-full min-h-[56px] flex items-center justify-between px-4 py-3.5 rounded-4xl bg-ink-900 border border-hairline"
            >
              <div className="flex items-center gap-3">
                {pushSubscribed ? (
                  <Bell className="w-5 h-5 text-primary" />
                ) : (
                  <BellOff className="w-5 h-5 text-tertiary" />
                )}
                <div className="text-left">
                  <p className="text-sm font-semibold text-white">Notifications</p>
                  <p className="text-[13px] leading-[16.5px] text-tertiary">
                    {pushSubscribed ? 'On. Likes, comments, messages and shows starting.' : 'Off. Turn on to hear about messages and shows starting.'}
                  </p>
                </div>
              </div>
              <div className={`w-10 h-6 rounded-full flex items-center px-0.5 transition-colors flex-shrink-0 ${pushSubscribed ? 'bg-gold-400 justify-end' : 'bg-white/15 justify-start'}`}>
                <div className="w-5 h-5 rounded-full bg-[#fff]" />
              </div>
            </button>
          </div>
        )}

        {/* ─── Account Actions ─── */}
        <div className="px-4 mb-8 space-y-3">
          <button
            onClick={logout}
            className="w-full min-h-[48px] py-3 rounded-full bg-ink-800 text-primary text-sm font-semibold flex items-center justify-center gap-2 transition-opacity duration-[90ms] active:opacity-60"
          >
            <LogOut className="w-4 h-4" />
            Log out
          </button>

          <button
            onClick={async () => {
              if (!confirm('Are you sure you want to delete your account? This action cannot be undone. All your data, posts, and history will be permanently removed.')) return;
              if (!confirm('This is your final confirmation. Delete account permanently?')) return;
              const token = localStorage.getItem('token');
              if (!token) return;
              try {
                const res = await fetch(`${API_URL}/api/users/me`, {
                  method: 'DELETE',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                  body: JSON.stringify({ confirm: 'DELETE' }),
                });
                if (res.ok) {
                  localStorage.clear();
                  router.push('/');
                } else {
                  const data = await res.json().catch(() => ({}));
                  alert(data?.error?.message || "Your account wasn't deleted. Try again.");
                }
              } catch {
                alert("Your account wasn't deleted. Try again.");
              }
            }}
            className="w-full min-h-[44px] py-3 rounded-full text-tertiary text-[13px] leading-4 font-medium flex items-center justify-center gap-2"
          >
            Delete account
          </button>
        </div>
      </div>
      <BuyCoinsModal
        open={showBuyCoins}
        onClose={() => setShowBuyCoins(false)}
        currentBalance={user?.threadBalance || 0}
        onPurchased={(newBal) => {
          if (user) setUser({ ...user, threadBalance: newBal });
        }}
      />
      <ImageLightbox src={zoomSrc} onClose={() => setZoomSrc(null)} />
    </Layout>
  );
}

function StatTile({ label, value, delay = 0 }: { label: string; value: string; delay?: number }) {
  return (
    <div
      className="rounded-2xl bg-ink-900 border border-hairline px-4 py-3 text-center animate-rise opacity-0"
      style={{ animationDelay: `${delay}ms` }}
    >
      <p className="text-white text-lg font-bold tracking-tight leading-none">{value}</p>
      <p className="text-tertiary text-[13px] leading-[16.5px] mt-1.5">{label}</p>
    </div>
  );
}

function MenuItem({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between min-h-[52px] px-4 py-3.5 rounded-4xl bg-ink-900 border border-hairline transition-opacity duration-[90ms] active:opacity-60"
    >
      <span className="flex items-center gap-3 text-sm font-medium text-primary">
        <span className="text-secondary">{icon}</span>
        {label}
      </span>
      <ChevronRight className="w-4 h-4 text-tertiary" />
    </Link>
  );
}

function PolicyLink({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between min-h-[48px] px-4 py-3 transition-opacity duration-[90ms] active:opacity-60"
    >
      <span className="flex items-center gap-3 text-sm text-tertiary">
        <span className="text-tertiary">{icon}</span>
        {label}
      </span>
      <ChevronRight className="w-4 h-4 text-tertiary" />
    </Link>
  );
}
