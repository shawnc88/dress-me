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
  Sparkles, Video, Gift, Settings, LogOut, Bell, BellOff, Coins,
} from 'lucide-react';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { ShareProfileButton } from '@/components/ui/ShareProfileButton';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { PlusCard } from '@/components/plus/PlusCard';
import { fetchWithTimeout } from '@/utils/api';
import { useAuthStore } from '@/store/authStore';

// No ambient WebGL on this page — the hero is pure CSS (.celebration-canvas + .grain).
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
      setMessage('Profile updated!');
      setEditing(false);
    } catch {
      setMessage('Failed to update profile');
    } finally {
      setSaving(false);
    }
  }

  function logout() {
    // Full reset: clears token + snapshot, disconnects the shared socket.
    useAuthStore.getState().logout();
    router.push('/');
  }

  if (loading || !user) {
    return (
      <Layout>
        <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 border-2 border-brand-500/70 border-t-transparent rounded-full animate-spin" />
          <p className="text-decorative text-[11px] tracking-[0.24em] uppercase">Loading your profile</p>
        </div>
      </Layout>
    );
  }

  const isCreator = user.role === 'CREATOR' || user.role === 'ADMIN';

  return (
    <Layout>
      <Head>
        <title>{user.displayName} - Be With Me</title>
      </Head>

      <div className="max-w-[630px] mx-auto">
        {/* ─── Hero — colorful celebration canvas, pure CSS (no WebGL) ─── */}
        <div className="relative h-48 celebration-canvas grain overflow-hidden">
          {/* Extra color washes — all CSS, decorative only */}
          <div className="absolute -top-10 -left-12 w-56 h-56 bg-brand-500/[0.14] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -top-6 right-4 w-48 h-48 bg-accent-violet/[0.14] rounded-full blur-3xl pointer-events-none" />
          <div className="absolute top-8 right-24 w-40 h-40 bg-accent-cyan/[0.10] rounded-full blur-3xl pointer-events-none" />
          {/* Multicolor hairline at the crest */}
          <div className="absolute top-0 left-0 right-0 h-px gradient-celebration opacity-60 pointer-events-none" />
          <div className="absolute bottom-0 left-0 right-0 h-20 bg-gradient-to-t from-surface-dark to-transparent pointer-events-none" />
        </div>

        {/* ─── Avatar + Info ─── */}
        <div className="px-4 -mt-14 relative z-10">
          <div className="flex items-end gap-4 mb-4">
            {/* Avatar in a vibrant multicolor frame */}
            <motion.button
              whileTap={{ scale: 0.95 }}
              onClick={() => avatarInputRef.current?.click()}
              disabled={avatarUploading}
              data-guide="profile-photo"
              className="relative flex-shrink-0"
            >
              <div className={`w-24 h-24 ${isCreator ? 'ring-creator shadow-glow-sm' : 'rounded-full p-[2px] bg-gradient-to-br from-brand-500/50 via-accent-violet/30 to-accent-sky/40'}`}>
                <div className="w-full h-full rounded-full bg-surface-dark overflow-hidden flex items-center justify-center">
                  {avatarUploading ? (
                    <Loader2 className="w-8 h-8 animate-spin text-brand-400" />
                  ) : user.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-3xl font-extrabold text-white">
                      {user.displayName.charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
              </div>
              <div className="absolute bottom-1 right-1 w-7 h-7 rounded-full bg-brand-500 border-2 border-surface-dark flex items-center justify-center shadow-glow">
                <Camera className="w-3.5 h-3.5 text-white" />
              </div>
            </motion.button>
            <input ref={avatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarUpload} className="hidden" />

            {/* Name + username — bold, universal voice */}
            <div className="pb-1 min-w-0 animate-rise opacity-0">
              <h1 className="text-3xl font-extrabold tracking-tight leading-[1.05] text-white truncate">{user.displayName}</h1>
              <p className="text-tertiary text-sm mt-1">@{user.username}</p>
            </div>
          </div>

          {/* Bio */}
          {user.bio && (
            <p className="text-tertiary text-sm mb-5 leading-relaxed animate-rise opacity-0" style={{ animationDelay: '80ms' }}>{user.bio}</p>
          )}

          {/* Thread balance + Buy */}
          <div className="mb-4">
            <div className="rounded-4xl bg-gradient-to-b from-white/[0.06] to-white/[0.02] backdrop-blur-2xl border border-white/10 shadow-glass flex items-center justify-between px-4 py-3.5 animate-rise opacity-0" style={{ animationDelay: '140ms' }}>
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-full bg-accent-amber/10 border border-accent-amber/25 flex items-center justify-center">
                  <Coins className="w-4 h-4 text-accent-amber" />
                </span>
                <div>
                  <span className="text-2xl font-extrabold tracking-tight leading-none text-white">{user.threadBalance.toLocaleString()}</span>
                  <span className="text-decorative text-xs ml-1.5">threads</span>
                </div>
              </div>
              <motion.button
                whileTap={{ scale: 0.95 }}
                onClick={() => setShowBuyCoins(true)}
                className="glimmer min-h-[44px] px-5 rounded-full overflow-hidden bg-accent-amber/10 border border-accent-amber/30 text-accent-amber text-xs font-bold shadow-glow-amber"
              >
                Buy Threads
              </motion.button>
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
          <div className="flex gap-3 mb-6">
            <motion.button
              whileTap={{ scale: 0.95 }}
              onClick={() => setEditing(!editing)}
              className="flex-1 min-h-[48px] px-4 py-3 rounded-full bg-white/[0.04] backdrop-blur-xl border border-white/15 text-primary text-sm font-semibold hover:border-accent-cyan/50 hover:text-white transition-all duration-300 flex items-center justify-center gap-2"
            >
              <Settings className="w-4 h-4" />
              Edit Profile
            </motion.button>
            {isCreator ? (
              <Link
                href="/dashboard/go-live"
                className="glimmer flex-1 min-h-[48px] px-4 py-3 rounded-full overflow-hidden bg-gold-400 text-black text-sm font-bold shadow-gold-sm hover:brightness-110 transition-all duration-300 active:scale-[0.97] flex items-center justify-center gap-2"
              >
                <Video className="w-4 h-4" />
                Go Live
              </Link>
            ) : (
              <Link
                href="/become-creator"
                className="glimmer flex-1 min-h-[48px] px-4 py-3 rounded-full overflow-hidden bg-gold-400 text-black text-sm font-bold shadow-gold-sm hover:brightness-110 transition-all duration-300 active:scale-[0.97] flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                Become Creator
              </Link>
            )}
            <ShareProfileButton
              username={user.username}
              displayName={user.displayName}
              iconClassName="w-4 h-4"
              className="min-h-[48px] min-w-[48px] px-3 rounded-full bg-white/[0.04] backdrop-blur-xl border border-white/15 text-primary hover:border-accent-cyan/50 hover:text-white transition-all duration-300 flex items-center justify-center"
            />
          </div>
        </div>

        {/* ─── Edit Form (collapsible) ─── */}
        {editing && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="px-4 mb-6"
          >
            <form
              onSubmit={handleSubmit}
              className="relative overflow-hidden rounded-4xl bg-gradient-to-b from-white/[0.07] to-white/[0.02] backdrop-blur-2xl border border-white/10 shadow-glass p-6 space-y-4"
            >
              {/* Multicolor hairline crest — decorative only */}
              <div className="absolute top-0 left-0 right-0 h-px gradient-celebration opacity-70 pointer-events-none" />

              <h2 className="text-lg font-extrabold tracking-tight text-white">Make it yours</h2>

              {message && (
                <div className={`px-4 py-3 rounded-2xl text-sm border ${
                  message.includes('Failed')
                    ? 'bg-live/10 border-live/20 text-live'
                    : 'bg-accent-green/10 border-accent-green/20 text-accent-green'
                }`}>
                  {message}
                </div>
              )}

              <div>
                <label className="block text-[11px] tracking-[0.18em] uppercase text-tertiary mb-2">Display Name</label>
                <input
                  type="text"
                  value={form.displayName}
                  onChange={(e) => setForm((p) => ({ ...p, displayName: e.target.value }))}
                  required
                  className="w-full min-h-[48px] rounded-2xl bg-white/[0.04] border border-white/10 px-4 py-3.5 text-white placeholder-white/35 transition-all duration-200 focus:outline-none focus:border-brand-500/60 focus:bg-white/[0.06] focus:ring-1 focus:ring-brand-500/40 focus:shadow-glow-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] tracking-[0.18em] uppercase text-tertiary mb-2">Bio</label>
                <textarea
                  value={form.bio}
                  onChange={(e) => setForm((p) => ({ ...p, bio: e.target.value }))}
                  rows={3}
                  maxLength={500}
                  className="w-full rounded-2xl bg-white/[0.04] border border-white/10 px-4 py-3.5 text-white placeholder-white/35 transition-all duration-200 focus:outline-none focus:border-gold-400/60 focus:bg-white/[0.06] focus:ring-1 focus:ring-gold-400/40 resize-none"
                  placeholder="Tell viewers about yourself..."
                />
                <p className="text-[11px] text-decorative mt-1.5 text-right tabular-nums">{form.bio.length}/500</p>
              </div>

              {isCreator && (
                <div>
                  <label className="block text-[11px] tracking-[0.18em] uppercase text-tertiary mb-2">Your other pages</label>
                  <p className="text-xs text-tertiary mb-2.5">Shown on your profile so fans can find you everywhere. Just the username.</p>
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
                        className="w-full min-h-[48px] rounded-2xl bg-white/[0.04] border border-white/10 px-4 py-3 text-white placeholder-white/35 focus:outline-none focus:border-gold-400/60 focus:ring-1 focus:ring-gold-400/40"
                      />
                    ))}
                  </div>
                  <p className="text-xs text-tertiary mt-2">Add your YouTube handle and your newest videos show up on your profile by themselves.</p>

                  <label className="block text-[11px] tracking-[0.18em] uppercase text-tertiary mt-5 mb-2">Add a post by link</label>
                  <p className="text-xs text-tertiary mb-2.5">Paste a link to one of your Instagram, TikTok or YouTube posts.</p>
                  <div className="flex gap-2">
                    <input
                      type="url"
                      inputMode="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      value={pasteUrl}
                      onChange={(e) => setPasteUrl(e.target.value)}
                      placeholder="https://"
                      className="flex-1 min-w-0 min-h-[48px] rounded-2xl bg-white/[0.04] border border-white/10 px-4 py-3 text-white placeholder-white/35 focus:outline-none focus:border-gold-400/60 focus:ring-1 focus:ring-gold-400/40"
                    />
                    <button
                      type="button"
                      onClick={addLinkedPost}
                      disabled={pasting || !pasteUrl.trim()}
                      className="min-h-[48px] px-5 rounded-2xl bg-gold-400 text-black text-sm font-bold disabled:opacity-40"
                    >
                      {pasting ? 'Adding' : 'Add'}
                    </button>
                  </div>
                  {pasteMsg && <p role="status" className="text-xs text-secondary mt-2">{pasteMsg}</p>}
                  {linkedPosts.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {linkedPosts.map((lp) => (
                        <li key={lp.id} className="flex items-center gap-2 rounded-xl bg-white/[0.04] border border-white/10 pl-3 pr-1 min-h-[44px]">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-gold-300 flex-shrink-0">{lp.platform}</span>
                          <span className="text-[13px] text-secondary truncate flex-1">{lp.title}</span>
                          <button
                            type="button"
                            onClick={() => removeLinkedPost(lp.id)}
                            aria-label={`Remove ${lp.title}`}
                            className="min-w-[44px] min-h-[44px] text-tertiary hover:text-white text-sm"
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
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  type="button"
                  onClick={() => setEditing(false)}
                  className="flex-1 min-h-[48px] px-4 py-3 rounded-full bg-white/[0.04] backdrop-blur-xl border border-white/15 text-primary text-sm font-semibold hover:border-white/30 hover:text-white transition-all duration-300"
                >
                  Cancel
                </motion.button>
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  type="submit"
                  disabled={saving}
                  className="glimmer flex-[2] min-h-[48px] px-4 py-3 rounded-full overflow-hidden bg-gold-400 text-black text-sm font-bold shadow-gold-sm hover:brightness-110 transition-all duration-300 disabled:opacity-50 flex items-center justify-center"
                >
                  {saving ? 'Saving...' : 'Save Changes'}
                </motion.button>
              </div>
            </form>
          </motion.div>
        )}

        {/* ─── Menu Items ─── */}
        <div className="px-4 space-y-2 mb-6">
          {isCreator && (
            <>
              <MenuItem href="/dashboard" icon={<Video className="w-5 h-5" />} label="Creator Dashboard" />
              <MenuItem href="/dashboard/analytics" icon={<Sparkles className="w-5 h-5" />} label="Analytics" />
            </>
          )}
          <MenuItem href="/giveaways" icon={<Gift className="w-5 h-5" />} label="Giveaways" />
        </div>

        {/* ─── My reels: the same tiles a visitor sees on my public page ─── */}
        {reels.length > 0 && (
          <div className="px-4 mb-6">
            <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">Reels</p>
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
            <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">Past lives</p>
            <PastLivesGrid lives={pastLives} unlocked className="grid grid-cols-3 gap-0.5 rounded-4xl overflow-hidden" />
          </div>
        )}

        {/* ─── Content Grid ─── */}
        {posts.length > 0 && (
          <div className="px-4 mb-6">
            <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">Posts</p>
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
          <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">Legal</p>
          <div className="rounded-4xl bg-gradient-to-b from-white/[0.06] to-white/[0.02] backdrop-blur-2xl border border-white/10 shadow-glass overflow-hidden divide-y divide-white/5">
            <PolicyLink href="/terms" icon={<FileText className="w-4 h-4" />} label="Terms of Service" />
            <PolicyLink href="/privacy" icon={<Shield className="w-4 h-4" />} label="Privacy Policy" />
            <PolicyLink href="/safety" icon={<Shield className="w-4 h-4" />} label="Content Policy" />
            <PolicyLink href="/giveaway-rules" icon={<FileText className="w-4 h-4" />} label="Giveaway Rules" />
          </div>
        </div>

        {/* ─── Push Notifications ─── */}
        {pushSupported && (
          <div className="px-4 mb-6">
            <button
              onClick={() => pushSubscribed ? pushUnsubscribe() : pushSubscribe()}
              className={`w-full min-h-[56px] flex items-center justify-between px-4 py-3.5 rounded-4xl backdrop-blur-xl transition-colors ${
                pushSubscribed ? 'bg-brand-500/10 border border-brand-500/20 hover:bg-brand-500/15' : 'bg-white/[0.04] border border-white/[0.07] hover:bg-white/[0.06]'
              }`}
            >
              <div className="flex items-center gap-3">
                {pushSubscribed ? (
                  <Bell className="w-5 h-5 text-brand-500" />
                ) : (
                  <BellOff className="w-5 h-5 text-tertiary" />
                )}
                <div className="text-left">
                  <p className="text-sm font-semibold text-white">Push Notifications</p>
                  <p className="text-[11px] text-tertiary">
                    {pushSubscribed ? 'Enabled — you\'ll get alerts for likes, comments & more' : 'Get notified when someone interacts with your content'}
                  </p>
                </div>
              </div>
              <div className={`w-10 h-6 rounded-full flex items-center px-0.5 transition-colors flex-shrink-0 ${pushSubscribed ? 'bg-brand-500 justify-end' : 'bg-white/15 justify-start'}`}>
                <div className="w-5 h-5 rounded-full bg-white shadow-sm" />
              </div>
            </button>
          </div>
        )}

        {/* ─── Account Actions ─── */}
        <div className="px-4 mb-8 space-y-3">
          <motion.button
            whileTap={{ scale: 0.97 }}
            onClick={logout}
            className="w-full min-h-[48px] py-3 rounded-full bg-live/10 border border-live/15 text-live text-sm font-semibold flex items-center justify-center gap-2 hover:bg-live/20 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Log Out
          </motion.button>

          <motion.button
            whileTap={{ scale: 0.97 }}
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
                  alert(data?.error?.message || 'Failed to delete account. Please try again.');
                }
              } catch {
                alert('Failed to delete account. Please try again.');
              }
            }}
            className="w-full min-h-[44px] py-3 rounded-full bg-white/[0.02] border border-white/5 text-decorative text-xs font-medium flex items-center justify-center gap-2 hover:bg-white/5 transition-colors"
          >
            Delete Account
          </motion.button>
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
      className="rounded-2xl bg-gradient-to-b from-white/[0.06] to-white/[0.02] backdrop-blur-2xl border border-white/10 shadow-glass px-4 py-3 text-center animate-rise opacity-0"
      style={{ animationDelay: `${delay}ms` }}
    >
      <p className="text-white text-lg font-bold tracking-tight leading-none">{value}</p>
      <p className="text-tertiary text-[11px] tracking-[0.22em] uppercase mt-1.5">{label}</p>
    </div>
  );
}

function MenuItem({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between min-h-[52px] px-4 py-3.5 rounded-4xl bg-white/[0.04] backdrop-blur-xl border border-white/[0.06] hover:bg-white/[0.07] hover:border-brand-500/25 transition-colors"
    >
      <span className="flex items-center gap-3 text-sm font-medium text-primary">
        <span className="text-brand-400/80">{icon}</span>
        {label}
      </span>
      <ChevronRight className="w-4 h-4 text-decorative" />
    </Link>
  );
}

function PolicyLink({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between min-h-[48px] px-4 py-3 hover:bg-white/5 transition-colors"
    >
      <span className="flex items-center gap-3 text-sm text-tertiary">
        <span className="text-decorative">{icon}</span>
        {label}
      </span>
      <ChevronRight className="w-4 h-4 text-white/20" />
    </Link>
  );
}
