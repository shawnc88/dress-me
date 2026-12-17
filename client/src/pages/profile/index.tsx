import { ImageLightbox } from '@/components/ui/ImageLightbox';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useState, useRef, FormEvent, ChangeEvent } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { Layout } from '@/components/layout/Layout';
import {
  Camera, Loader2, FileText, Shield, ChevronRight,
  Sparkles, Video, Gift, LogOut, Bell, BellOff, Coins, Grid3x3, Clapperboard, Play, Sun, Moon, SunMoon,
} from 'lucide-react';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { ShareProfileButton } from '@/components/ui/ShareProfileButton';
import { BuyCoinsModal } from '@/components/payment/BuyCoinsModal';
import { PlusCard } from '@/components/plus/PlusCard';
import { fetchWithTimeout } from '@/utils/api';
import { useAuthStore } from '@/store/authStore';
import { getThemeMode, setThemeMode, type ThemeMode } from '@/utils/theme';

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
  const [pub, setPub] = useState<any>(null);
  const [theme, setTheme] = useState<ThemeMode>('auto');
  useEffect(() => { setTheme(getThemeMode()); }, []);
  const [tab, setTab] = useState<'posts' | 'reels'>('posts');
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

    // Posts load independently — they must never block first paint.
    fetchWithTimeout(`${API_URL}/api/posts?limit=30`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.json() : { posts: [] }))
      .then((data) => setPosts(data.posts || []))
      .catch(() => {});
  }, [router]);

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
        if (d) setPub(d);
        const sl = d?.user?.creatorProfile?.socialLinks;
        if (sl) setLinks({ instagram: sl.instagram || '', tiktok: sl.tiktok || '', youtube: sl.youtube || '' });
        if (Array.isArray(d?.externalPosts)) setLinkedPosts(d.externalPosts);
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
  // The public-profile response is the source for the grid; the feed fetch
  // covers the moment before it lands.
  const myPosts: any[] = pub?.posts ?? posts.filter((p: any) => p.userId === user.id);
  const myReels: any[] = pub?.reels ?? [];

  return (
    <Layout>
      <Head>
        <title>{user.displayName} - Be With Me</title>
      </Head>

      <div className="max-w-[630px] mx-auto">
        {/* ─── Header: photo left, numbers right ─── */}
        <div className="px-4 pt-5">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              disabled={avatarUploading}
              aria-label="Change profile photo"
              className="relative flex-shrink-0 active:opacity-80 transition-opacity"
            >
              <span className="block w-[86px] h-[86px] rounded-full p-[2px] bg-gradient-to-tr from-gold-500 via-gold-300 to-brand-400">
                <span className="w-full h-full rounded-full bg-surface-dark p-[3px] flex">
                  <span className="w-full h-full rounded-full bg-ink-700 overflow-hidden flex items-center justify-center">
                    {avatarUploading ? (
                      <Loader2 className="w-6 h-6 animate-spin text-gold-300" />
                    ) : user.avatarUrl ? (
                      <img src={user.avatarUrl} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <span className="font-display text-[30px] font-bold text-white">
                        {user.displayName.charAt(0).toUpperCase()}
                      </span>
                    )}
                  </span>
                </span>
              </span>
              <span className="absolute bottom-0 right-0 w-[26px] h-[26px] rounded-full bg-gold-400 border-[3px] border-surface-dark flex items-center justify-center">
                <Camera className="w-3 h-3 text-black" strokeWidth={2.4} />
              </span>
            </button>
            <input ref={avatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarUpload} className="hidden" />

            <dl className="flex-1 grid grid-cols-3 text-center">
              <Stat value={myPosts.length} label="posts" />
              <Stat value={pub?.user?.followerCount ?? 0} label="followers" />
              <Stat value={myReels.length} label="reels" />
            </dl>
          </div>

          <div className="mt-3.5">
            <h1 className="font-display text-[19px] font-bold tracking-[-0.02em] leading-tight text-white">{user.displayName}</h1>
            <p className="text-tertiary text-[14px] leading-snug">@{user.username}</p>
            {user.bio ? (
              <p className="text-primary text-[14px] leading-[1.45] mt-2 whitespace-pre-line">{user.bio}</p>
            ) : (
              <button type="button" onClick={() => setEditing(true)} className="text-gold-300 text-[14px] mt-2 min-h-[32px]">
                Add a bio
              </button>
            )}
          </div>

          {/* ─── Actions: one gold, the rest quiet ─── */}
          <div className="flex gap-2 mt-4">
            <button type="button" onClick={() => setEditing(!editing)} className="q-btn q-btn-quiet flex-1">
              Edit profile
            </button>
            <ShareProfileButton
              username={user.username}
              displayName={user.displayName}
              label="Share profile"
              iconClassName="hidden"
              className="q-btn q-btn-quiet flex-1"
            />
            {isCreator ? (
              <Link href="/dashboard/go-live" className="q-btn q-btn-gold flex-1">
                <Video className="w-4 h-4" strokeWidth={2.2} />
                Go live
              </Link>
            ) : (
              <Link href="/become-creator" className="q-btn q-btn-gold flex-1">
                Go creator
              </Link>
            )}
          </div>

          {/* ─── Wallet: one line, not a card ─── */}
          <div className="mt-4 flex items-center justify-between border-y border-hairline py-1">
            <p className="flex items-center gap-2 text-[14px] text-secondary">
              <Coins className="w-4 h-4 text-gold-400" strokeWidth={2} />
              <span>
                <span className="text-white font-semibold tabular-nums">{user.threadBalance.toLocaleString()}</span> Threads
              </span>
            </p>
            <button type="button" onClick={() => setShowBuyCoins(true)} className="min-h-[44px] pl-4 text-[14px] font-semibold text-gold-300 active:opacity-60">
              Buy Threads
            </button>
          </div>
        </div>

        {/* ─── Tabs + grid ─── */}
        <div className="mt-2" role="tablist" aria-label="Your content">
          <div className="grid grid-cols-2 border-b border-hairline">
            {([
              ['posts', 'Posts', <Grid3x3 key="g" className="w-[22px] h-[22px]" strokeWidth={1.8} />],
              ['reels', 'Reels', <Clapperboard key="c" className="w-[22px] h-[22px]" strokeWidth={1.8} />],
            ] as const).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                aria-label={label}
                onClick={() => setTab(key)}
                className={`relative h-12 flex items-center justify-center transition-colors ${tab === key ? 'text-white' : 'text-tertiary'}`}
              >
                {icon}
                {tab === key && <span className="absolute bottom-[-1px] inset-x-0 h-px bg-white" aria-hidden />}
              </button>
            ))}
          </div>

          {tab === 'posts' && (
            myPosts.length > 0 ? (
              <div className="grid grid-cols-3 gap-[2px]">
                {myPosts.map((post: any) => (
                  <button key={post.id} type="button" onClick={() => setZoomSrc(post.imageUrl)} aria-label="View photo" className="block aspect-[4/5] bg-ink-800 overflow-hidden">
                    <img src={post.imageUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                  </button>
                ))}
              </div>
            ) : (
              <EmptyGrid
                icon={<Camera className="w-7 h-7" strokeWidth={1.4} />}
                title="Share your first photo"
                body="Photos you post show up here and in your followers' feeds."
                href="/create"
                cta="Add a photo"
              />
            )
          )}

          {tab === 'reels' && (
            myReels.length > 0 ? (
              <div className="grid grid-cols-3 gap-[2px]">
                {myReels.map((reel: any) => {
                  const thumb = reel.thumbnailUrl || (reel.muxPlaybackId ? `https://image.mux.com/${reel.muxPlaybackId}/thumbnail.jpg?width=360&height=640&fit_mode=smartcrop` : null);
                  return (
                    <Link key={reel.id} href={`/reels/${reel.id}`} aria-label={reel.caption || 'Reel'} className="relative block aspect-[9/16] bg-ink-800 overflow-hidden">
                      {thumb && <img src={thumb} alt="" className="w-full h-full object-cover" loading="lazy" />}
                      <span className="absolute bottom-1.5 left-2 flex items-center gap-1 text-[12px] font-semibold text-white drop-shadow">
                        <Play className="w-3 h-3 fill-white" />
                        {(reel.viewsCount || 0).toLocaleString()}
                      </span>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <EmptyGrid
                icon={<Clapperboard className="w-7 h-7" strokeWidth={1.4} />}
                title="Post your first reel"
                body="Short videos bring new people to your lives."
                href="/create-reel"
                cta="Make a reel"
              />
            )
          )}
        </div>

        {/* Plus: the membership card. Renders the member hub, the one-line
            join card, or nothing at all (not on sale / iOS pre-approval). */}
        <div className="px-4 mt-6 mb-5">
          <PlusCard />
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

        {/* ─── Appearance ─── */}
        <div className="px-4 mb-6">
          <p className="text-[11px] tracking-[0.24em] uppercase text-tertiary mb-2.5 px-1">Appearance</p>
          <div role="radiogroup" aria-label="Appearance" className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-white/[0.06]">
            {([
              ['auto', 'Auto', <SunMoon key="a" className="w-4 h-4" />],
              ['light', 'Light', <Sun key="l" className="w-4 h-4" />],
              ['dark', 'Dark', <Moon key="d" className="w-4 h-4" />],
            ] as const).map(([mode, label, icon]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={theme === mode}
                onClick={() => { setThemeMode(mode); setTheme(mode); }}
                className={`min-h-[44px] rounded-xl flex items-center justify-center gap-2 text-[14px] font-semibold transition-colors ${
                  theme === mode ? 'bg-surface-dark text-white shadow-sm' : 'text-secondary'
                }`}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>
          <p className="text-[13px] text-tertiary mt-2 px-1">Auto follows your phone: light by day, dark at night.</p>
        </div>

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

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-secondary text-[13px] leading-tight">{label}</dt>
      <dd className="text-white text-[18px] font-bold leading-tight tabular-nums">{formatCount(value)}</dd>
    </div>
  );
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}

function EmptyGrid({ icon, title, body, href, cta }: { icon: React.ReactNode; title: string; body: string; href: string; cta: string }) {
  return (
    <div className="px-8 py-12 flex flex-col items-center text-center">
      <span className="w-16 h-16 rounded-full border border-white/25 text-white flex items-center justify-center">{icon}</span>
      <h2 className="font-display text-[20px] font-bold tracking-[-0.02em] text-white mt-4">{title}</h2>
      <p className="text-secondary text-[14px] leading-snug mt-1.5 max-w-[260px]">{body}</p>
      <Link href={href} className="text-gold-300 text-[14px] font-semibold min-h-[44px] flex items-center mt-1">
        {cta}
      </Link>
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
