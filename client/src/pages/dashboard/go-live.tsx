import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useState, FormEvent, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { motion } from 'framer-motion';
import { Layout } from '@/components/layout/Layout';
import { CoachMark } from '@/components/ui/CoachMark';
import { CATEGORIES } from '@/lib/categories';
import { DevicePreview } from '@/components/video/DevicePreview';
import { LiveStreamMetrics } from '@/components/ui/LiveStreamMetrics';
import { PartyPopper, ExternalLink, Radio, Sparkles, StopCircle, Crown, Users, Video } from 'lucide-react';
import { SuiteCandidateList } from '@/components/suite/SuiteCandidateList';
import { PostStreamSummaryCard } from '@/features/growth/PostStreamSummaryCard';
import { MoneyMomentPrompts } from '@/components/creator/MoneyMomentPrompts';
import { EarningsBreakdown } from '@/components/creator/EarningsBreakdown';
import { ViewerJoinNotifier, RecentJoinsPanel } from '@/components/creator/ViewerJoinNotifier';
import { InviteToRoomCard } from '@/components/creator/InviteToRoomCard';
import { ChatOverlay } from '@/components/chat/ChatOverlay';
import { GiftAnimationOverlay } from '@/components/ui/GiftAnimationOverlay';
import { MoneyMomentLayer } from '@/components/live-effects/MoneyMomentLayer';
import { HeartTapOverlay } from '@/components/ui/HeartTapOverlay';

const BrowserPublisher = dynamic(
  () => import('@/components/video/BrowserPublisher').then((m) => m.BrowserPublisher),
  { ssr: false },
);

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Step = 'form' | 'preview' | 'live' | 'ended' | 'scheduled';

export default function GoLive() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<string>('');
  const [scheduleLater, setScheduleLater] = useState(false);
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  const [step, setStep] = useState<Step>('form');

  // Studio "Teach a class" entry — preset the class defaults.
  useEffect(() => {
    if (router.isReady && router.query.mode === 'class') {
      setCategory('education');
      setScheduleLater(true);
    }
    // "Schedule my first show" from creator setup lands here.
    if (router.isReady && router.query.schedule === '1') setScheduleLater(true);
  }, [router.isReady, router.query.mode, router.query.schedule]);
  const [ending, setEnding] = useState(false);
  // Peak viewers of the stream that just ended (null until the summary loads).
  const [endedPeak, setEndedPeak] = useState<number | null>(null);
  const onSummaryLoaded = useCallback((sm: { peakViewers: number }) => setEndedPeak(sm.peakViewers), []);
  const [previewReady, setPreviewReady] = useState(false);

  const [streamId, setStreamId] = useState('');
  const [streamCreatorId, setStreamCreatorId] = useState('');
  const [streamTitle, setStreamTitle] = useState('');
  const [livekitToken, setLivekitToken] = useState('');
  const [livekitWsUrl, setLivekitWsUrl] = useState('');
  const [streamStatus, setStreamStatus] = useState('idle');
  const [suiteOpen, setSuiteOpen] = useState(false);
  const [showSuiteCandidates, setShowSuiteCandidates] = useState(false);
  const [suiteMaxGuests, setSuiteMaxGuests] = useState(3);

  useEffect(() => {
    const t = localStorage.getItem('token');
    if (!t) { router.push('/auth/login'); return; }
    setToken(t);
    fetch(`${API_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((data) => setUser(data.user))
      .catch(() => router.push('/auth/login'))
      .finally(() => setLoading(false));
  }, [router]);

  // Poll stream status when live
  useEffect(() => {
    if (!streamId || step === 'ended' || step === 'form') return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`${API_URL}/api/streams/${streamId}/status`);
        if (!res.ok) return;
        const data = await res.json();
        setStreamStatus(data.streamStatus);
      } catch {}
    }, 5000);
    return () => clearInterval(interval);
  }, [streamId, step]);

  async function createStream(e: FormEvent) {
    e.preventDefault();
    if (!token || !title.trim()) return;
    setCreating(true);
    setError('');

    try {
      const scheduling = scheduleLater && scheduledAt;
      if (scheduling && new Date(scheduledAt).getTime() < Date.now() + 5 * 60 * 1000) {
        setError('Pick a time at least 10 minutes from now.');
        setCreating(false);
        return;
      }
      // 1. Create Mux stream
      const res = await fetch(`${API_URL}/api/streams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          category: category || undefined,
          scheduledFor: scheduling ? new Date(scheduledAt).toISOString() : undefined,
          recurrenceRule: scheduling && repeatWeekly ? 'weekly' : undefined,
          ingestMode: 'rtmp',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to create stream');

      // Scheduling stops here — the stream sits SCHEDULED (visible in Explore
      // and /classes) until the creator comes back and goes live.
      if (scheduling) {
        setStreamId(data.stream.id);
        setStreamTitle(data.stream.title);
        setStep('scheduled');
        return;
      }

      // 2. Get LiveKit publisher token
      const tokenRes = await fetch(`${API_URL}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ streamId: data.stream.id }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok) throw new Error(tokenData.error?.message || 'Failed to get camera access');

      setStreamId(data.stream.id);
      setStreamCreatorId(data.stream.creatorId);
      setStreamTitle(data.stream.title);
      setLivekitToken(tokenData.token);
      setLivekitWsUrl(tokenData.wsUrl);
      setStep('preview');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  function goLive() {
    setStep('live');
  }

  // Called by BrowserPublisher AFTER tracks are confirmed published + 5s propagation
  const handleTracksReady = useCallback(async () => {
    if (!token || !streamId) return;
    // debug removed
    try {
      const res = await fetch(`${API_URL}/api/streams/${streamId}/live`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      // Go-live response received
      if (!res.ok) setError(data.error?.message || 'Failed to start stream');
    } catch (err: any) {
      setError(err.message);
    }
  }, [token, streamId]);

  async function endStream() {
    if (!token || !streamId || ending) return;
    setEnding(true);
    try {
      await fetch(`${API_URL}/api/streams/${streamId}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
    } catch {}
    setEnding(false);
    setStep('ended');
  }

  function resetForm() {
    setStep('form');
    setStreamId('');
    setStreamTitle('');
    setLivekitToken('');
    setPreviewReady(false);
    setTitle('');
    setDescription('');
    setCategory('');
    setError('');
    setStreamStatus('idle');
    setEndedPeak(null);
  }

  if (loading) {
    return <Layout><div className="min-h-[60vh] flex items-center justify-center"><div className="w-8 h-8 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div></Layout>;
  }

  const isCreator = user?.role === 'CREATOR' || user?.role === 'ADMIN';
  // The Mac build of the app has no live audio or video. Say so up front.
  const noLive = typeof window !== 'undefined'
    && (typeof window.RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia);

  return (
    <Layout>
      <Head><title>Go Live - Be With Me</title></Head>
      <div className="max-w-[630px] mx-auto px-4 py-6 pb-24 safe-area-pb">
        {/* ─── Slim celebration header ─── */}
        <div className="relative overflow-hidden celebration-canvas rounded-3xl border border-white/10 px-5 py-4 mb-6">
          <div
            className="pointer-events-none absolute top-0 inset-x-6 h-px bg-gradient-to-r from-live/60 via-brand-500/50 to-gold-400/50"
            aria-hidden
          />
          <div className="relative z-[2] flex items-center gap-3.5 animate-rise">
            <div className="w-11 h-11 rounded-full bg-live flex items-center justify-center shadow-glow-live flex-shrink-0">
              <Radio className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h1 className="font-extrabold tracking-tight text-2xl text-white leading-[1.05]">
                Go <span className="text-celebration">live</span>
              </h1>
              <p className="text-tertiary text-xs mt-0.5">Your people are waiting</p>
            </div>
          </div>
        </div>

        {noLive && (
          <div className="glass-card border-accent-amber/30 p-4 mb-5 text-sm text-accent-amber font-semibold leading-relaxed" role="status">
            Going live doesn&apos;t work in this version of the app, because it can&apos;t use the camera or microphone. Use your phone, or open bewithme.live in Safari or Chrome.
          </div>
        )}
        {error && (
          <div className="bg-live/10 backdrop-blur-xl border border-live/30 text-live px-4 py-3 rounded-2xl text-sm font-medium mb-6">
            {error}
          </div>
        )}

        {/* Not a creator */}
        {!isCreator && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="glass-card p-8 text-center">
            <Sparkles className="w-12 h-12 text-brand-500 mx-auto mb-4" />
            <h2 className="text-xl font-extrabold tracking-tight text-white mb-2">Become a creator</h2>
            <p className="text-tertiary mb-6 text-sm">Set up your creator profile and go live for your people.</p>
            <button data-guide="live-become-creator" onClick={() => router.push('/become-creator')} className="px-7 min-h-[48px] rounded-full gradient-celebration text-white text-sm font-bold shadow-glow hover:brightness-110 transition-all no-select">Start creator setup</button>
          </motion.div>
        )}

        {/* STEP 1: Title form */}
        {isCreator && step === 'form' && (
          // noValidate: native validation bubbles get orphaned in the iOS
          // webview (stuck floating across pages) — all checks are JS-side.
          <form onSubmit={createStream} noValidate className="glass-card p-6 space-y-5 animate-rise">
            <CoachMark id="golive-greet">
              Greet every person by name the second they join — it&apos;s the #1
              driver of follows and gifts. Your first 10 minutes set the room&apos;s energy.
            </CoachMark>
            <div className="bg-gold-400/10 border border-gold-400/20 text-gold-400 px-4 py-3 rounded-2xl text-sm font-medium">
              Stream straight from your camera. No extra apps needed!
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.18em] text-secondary mb-2">Stream title</label>
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={100}
                data-guide={title.trim() ? undefined : 'live-title'}
                className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white/[0.06] backdrop-blur-xl border border-white/10 text-white placeholder-white/25 focus:outline-none focus:ring-2 focus:ring-brand-500/60 focus:border-brand-500/40 transition-colors"
                placeholder="e.g., Friday night hangout — come vibe" />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.18em] text-secondary mb-2">Description (optional)</label>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={2}
                className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white/[0.06] backdrop-blur-xl border border-white/10 text-white placeholder-white/25 focus:outline-none focus:ring-2 focus:ring-brand-500/60 focus:border-brand-500/40 transition-colors resize-none"
                placeholder="Tell your people what to expect..." />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.18em] text-secondary mb-2">Category</label>
              <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1 pb-1">
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(category === c.id ? '' : c.id)}
                    className={`flex-shrink-0 min-h-[40px] px-3.5 py-2 rounded-full text-sm font-semibold border transition-all ${
                      category === c.id
                        ? 'bg-brand-500/25 border-brand-400/60 text-white shadow-glow'
                        : 'bg-white/[0.05] border-white/10 text-tertiary'
                    }`}
                  >
                    {c.icon} {c.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <button
                type="button"
                onClick={() => setScheduleLater(v => !v)}
                className={`w-full min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold border transition-all flex items-center justify-between ${
                  scheduleLater
                    ? 'bg-gold-400/15 border-gold-400/40 text-gold-400'
                    : 'bg-white/[0.05] border-white/10 text-tertiary'
                }`}
              >
                <span>📅 Schedule for later{category === 'education' ? ' — teach a class' : ''}</span>
                <span className="text-xs">{scheduleLater ? 'On' : 'Off'}</span>
              </button>
              {scheduleLater && (
                <>
                  <input
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => { setScheduledAt(e.target.value); setError(''); }}
                    className="mt-2.5 w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white/[0.06] backdrop-blur-xl border border-white/10 text-white focus:outline-none focus:ring-2 focus:ring-gold-400/50 focus:border-gold-400/30 transition-colors [color-scheme:dark]"
                  />
                  {/* A standing show is the retention loop — set it up once. */}
                  <button
                    type="button"
                    onClick={() => setRepeatWeekly(v => !v)}
                    className={`mt-2.5 w-full min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold border transition-all flex items-center justify-between ${
                      repeatWeekly
                        ? 'bg-brand-500/15 border-brand-400/40 text-brand-300'
                        : 'bg-white/[0.05] border-white/10 text-tertiary'
                    }`}
                  >
                    <span>🔁 Repeat every week{scheduledAt ? ` (${new Date(scheduledAt).toLocaleDateString(undefined, { weekday: 'long' })}s)` : ''}</span>
                    <span className="text-xs">{repeatWeekly ? 'On' : 'Off'}</span>
                  </button>
                  {repeatWeekly && (
                    <p className="mt-1.5 text-tertiary text-[11px] px-1">
                      Your show reschedules itself every week — fans who tap &ldquo;I&apos;m going&rdquo; stay on the list.
                    </p>
                  )}
                </>
              )}
            </div>
            <button type="submit" disabled={creating || !title.trim() || (scheduleLater && !scheduledAt)}
              data-guide={title.trim() ? 'live-start' : undefined}
              className="w-full min-h-[48px] py-3 rounded-full gradient-celebration text-white text-sm font-bold shadow-glow hover:brightness-110 transition-all disabled:opacity-50 no-select">
              {creating ? (scheduleLater ? 'Scheduling...' : 'Setting up...') : scheduleLater ? (category === 'education' ? 'Schedule class' : 'Schedule stream') : 'Set up camera'}
            </button>
          </form>
        )}

        {/* STEP 1b: Scheduled confirmation */}
        {isCreator && step === 'scheduled' && (
          <div className="glass-card p-8 text-center animate-rise">
            <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-gold-400/15 border border-gold-400/30 flex items-center justify-center shadow-gold-sm">
              <span className="text-2xl">📅</span>
            </div>
            <p className="text-white text-xl font-extrabold tracking-tight mb-1">
              {category === 'education' ? 'Class scheduled!' : 'Stream scheduled!'}
            </p>
            <p className="text-tertiary text-sm mb-1">{streamTitle}</p>
            <p className="text-tertiary text-sm mb-6">
              {scheduledAt && new Date(scheduledAt).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            </p>
            <div className="space-y-2.5 max-w-xs mx-auto">
              <button
                onClick={async () => {
                  // Always the landing page — the raw stream room is a dead
                  // end until the stream is actually live.
                  const url = `https://bewithme.live/class/${streamId}`;
                  if (typeof navigator.share === 'function') {
                    try { await navigator.share({ title: streamTitle, url }); return; } catch {}
                  }
                  try { await navigator.clipboard.writeText(url); } catch {}
                }}
                className="w-full min-h-[48px] py-3 rounded-full gradient-celebration text-white text-sm font-bold shadow-glow hover:brightness-110 transition-all no-select"
              >
                Share the link
              </button>
              <button
                onClick={() => { setStep('form'); setTitle(''); setDescription(''); setScheduledAt(''); setStreamId(''); }}
                className="w-full min-h-[44px] py-2.5 rounded-full bg-white/[0.05] border border-white/10 text-secondary text-sm font-semibold hover:text-white transition-colors no-select"
              >
                Schedule another
              </button>
            </div>
            <p className="text-decorative text-xs mt-5">
              When it&apos;s time, come back here and go live — your{' '}
              {category === 'education' ? 'class' : 'stream'} is already on the calendar.
            </p>
          </div>
        )}

        {/* STEP 2: Camera preview */}
        {isCreator && step === 'preview' && (
          <div className="space-y-5 animate-rise">
            <div className="glass-card border-accent-amber/25 p-4 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-accent-amber/15 border border-accent-amber/25 flex items-center justify-center flex-shrink-0">
                <Radio className="w-4 h-4 text-accent-amber" />
              </div>
              <p className="text-accent-amber text-sm font-semibold">Check your camera and mic before going live</p>
            </div>
            <DevicePreview onReady={() => setPreviewReady(true)} onError={(msg) => setError(msg)} />
            <InviteToRoomCard streamId={streamId} title={streamTitle} mode="preview" />
            <div className="flex gap-3">
              <button onClick={resetForm} className="flex-1 min-h-[48px] py-2.5 rounded-full bg-white/[0.06] backdrop-blur-xl border border-white/12 text-primary text-sm font-semibold hover:bg-white/10 transition-colors">Back</button>
              <button onClick={goLive} disabled={!previewReady} data-guide="live-go"
                className="flex-[2] min-h-[48px] py-3 rounded-full bg-live text-white text-sm font-bold shadow-glow-live hover:brightness-110 transition-all disabled:opacity-50 disabled:shadow-none no-select">
                Go live now
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Broadcasting */}
        {isCreator && step === 'live' && (
          <div className="space-y-5">
            {/* Wrap video + overlays together so the overlays' absolute
                positioning lands on the actual video rectangle, not the
                whole page. Streamer now sees the same gift + heart
                animations their viewers see. */}
            <div className="relative">
              <BrowserPublisher
                token={livekitToken}
                wsUrl={livekitWsUrl}
                streamTitle={streamTitle}
                onTracksReady={handleTracksReady}
                onDisconnect={endStream}
              />
              {streamStatus === 'LIVE' && streamId && (
                <>
                  <GiftAnimationOverlay streamId={streamId} />
                  {/* The broadcaster's own money feedback — gifts as dollars */}
                  <MoneyMomentLayer streamId={streamId} />
                  <HeartTapOverlay streamId={streamId} />
                </>
              )}
            </div>

            {streamStatus === 'LIVE' && (
              <>
                {/* Floating toast stack + inline panel for realtime viewer joins */}
                <ViewerJoinNotifier streamId={streamId} />

                <InviteToRoomCard streamId={streamId} title={streamTitle} />

                {/* Room chat: the broadcaster could not see or answer chat
                    from this screen, only from the viewer page. */}
                <div className="flex h-72 flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04]">
                  <ChatOverlay streamId={streamId} sidebar />
                </div>

                <LiveStreamMetrics streamId={streamId} />

                <RecentJoinsPanel streamId={streamId} />

                {/* ─── Money Moment Prompts ─── */}
                <MoneyMomentPrompts streamId={streamId} />

                {/* ─── Suite Controls ─── */}
                {!suiteOpen ? (
                  <motion.button
                    whileTap={{ scale: 0.97 }}
                    onClick={async () => {
                      try {
                        const t = localStorage.getItem('token');
                        const res = await fetch(`${API_URL}/api/streams/${streamId}/suite/open`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
                          body: JSON.stringify({ maxGuests: 3, isPublic: false, minTier: 'SUPPORTER' }),
                        });
                        const data = await res.json();
                        if (res.ok) {
                          setSuiteOpen(true);
                          setSuiteMaxGuests(data.suite?.maxGuests || 3);
                          setShowSuiteCandidates(true);
                        } else {
                          setError(data.error?.message || 'Failed to open Suite');
                        }
                      } catch (err: any) {
                        console.error('[Suite] Open failed:', err);
                        setError(`Failed to open Suite: ${err.message || 'network error'}`);
                      }
                    }}
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-gold-400/20 to-brand-500/20 border border-gold-400/30 text-white text-sm font-bold flex items-center justify-center gap-2 hover:from-gold-400/30 hover:to-brand-500/30 transition-all"
                  >
                    <Video className="w-4 h-4 text-gold-400" /> Open Be With Me Suite
                  </motion.button>
                ) : (
                  <div className="rounded-2xl bg-gold-400/10 border border-gold-400/20 p-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <Crown className="w-4 h-4 text-gold-400" />
                        <span className="text-gold-300 text-xs font-bold">Suite Active</span>
                      </div>
                      <button
                        onClick={() => setShowSuiteCandidates(!showSuiteCandidates)}
                        className="text-gold-400 text-[11px] font-medium"
                      >
                        {showSuiteCandidates ? 'Hide' : 'Show'} Candidates
                      </button>
                    </div>
                    {showSuiteCandidates && (
                      <SuiteCandidateList
                        streamId={streamId}
                        maxGuests={suiteMaxGuests}
                        onInvitesSent={async (ids) => {
                          setShowSuiteCandidates(false);
                          // Auto-join Suite as host after sending invites
                          try {
                            const t = localStorage.getItem('token');
                            const res = await fetch(`${API_URL}/api/streams/${streamId}/suite/join-token`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
                            });
                            const data = await res.json();
                            if (data.token && data.wsUrl) {
                              const params = new URLSearchParams({
                                token: data.token,
                                wsUrl: data.wsUrl,
                                room: data.room,
                                role: data.role,
                              });
                              // Navigate in same tab — egress keeps stream live for viewers
                              window.location.href = `/suite/${streamId}?${params.toString()}`;
                            } else {
                              setError(data.error?.message || 'Failed to get Suite token');
                            }
                          } catch (err: any) {
                            console.error('[Suite] Auto-join after invite failed:', err);
                            setError(`Failed to join Suite: ${err.message || 'network error'}`);
                          }
                        }}
                      />
                    )}
                    <div className="flex gap-2 mt-3">
                      <button
                        onClick={async () => {
                          try {
                            const t = localStorage.getItem('token');
                            const res = await fetch(`${API_URL}/api/streams/${streamId}/suite/join-token`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
                            });
                            const data = await res.json();
                            if (data.token && data.wsUrl) {
                              const params = new URLSearchParams({
                                token: data.token,
                                wsUrl: data.wsUrl,
                                room: data.room,
                                role: data.role,
                              });
                              // Navigate in same tab — egress keeps stream live for viewers
                              window.location.href = `/suite/${streamId}?${params.toString()}`;
                            } else {
                              setError(data.error?.message || 'Failed to get Suite token');
                            }
                          } catch (err: any) {
                            console.error('[Suite] Join as host failed:', err);
                            setError(`Failed to join Suite: ${err.message || 'network error'}`);
                          }
                        }}
                        className="flex-1 py-2 rounded-lg bg-gold-400/20 text-gold-300 text-xs font-bold flex items-center justify-center gap-1.5"
                      >
                        <Video className="w-3.5 h-3.5" /> Join Suite as Host
                      </button>
                      <button
                        onClick={async () => {
                          if (!confirm('Close the Suite? Guests will be disconnected. Your stream will continue.')) return;
                          try {
                            const t = localStorage.getItem('token');
                            await fetch(`${API_URL}/api/streams/${streamId}/suite/end`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
                            });
                            setSuiteOpen(false);
                            setShowSuiteCandidates(false);
                          } catch (err: any) {
                            console.error('[Suite] Close failed:', err);
                            setError(`Failed to close Suite: ${err.message || 'network error'}`);
                          }
                        }}
                        className="py-2 px-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-xs font-bold"
                      >
                        Close Suite
                      </button>
                    </div>
                  </div>
                )}

                <button onClick={() => window.open(`/stream/${streamId}`, '_blank')}
                  className="w-full py-2.5 rounded-xl bg-white/10 text-white text-sm font-semibold text-center inline-flex items-center justify-center gap-1">
                  View as Viewer <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        )}

        {/* STEP 4: Ended — with post-stream summary. A room nobody reached is
            not congratulated; it gets the one move that fills the next one. */}
        {isCreator && step === 'ended' && (
          <div className="space-y-4 animate-rise">
            {endedPeak === 0 ? (
              <div className="glass-card border-gold-400/25 p-6 text-center">
                <h2 className="text-lg font-extrabold tracking-tight text-white mb-1">Quiet room this time</h2>
                <p className="text-secondary text-sm leading-relaxed">
                  Every creator&apos;s first rooms start quiet. Rooms fill when people know the time:
                  schedule your next show, then share the link before you start.
                </p>
              </div>
            ) : (
              <div className="glass-card celebration-canvas p-6 text-center">
                <PartyPopper className="w-10 h-10 text-brand-500 mx-auto mb-3" />
                <h2 className="text-lg font-extrabold tracking-tight text-white mb-1">That&apos;s a wrap</h2>
                <p className="text-tertiary text-sm mb-4">Here&apos;s how it went</p>
              </div>
            )}
            {streamId && (
              <>
                <PostStreamSummaryCard creatorId={streamCreatorId} streamId={streamId} onLoaded={onSummaryLoaded} />
                {endedPeak !== 0 && <EarningsBreakdown streamId={streamId} creatorId={streamCreatorId} />}
              </>
            )}
            <button
              onClick={() => { resetForm(); setScheduleLater(true); }}
              className="w-full min-h-[48px] py-3 rounded-full bg-gold-400 text-black text-sm font-bold no-select"
            >
              Schedule my next show
            </button>
            <div className="flex gap-3">
              <button onClick={resetForm} className="flex-1 min-h-[48px] py-3 rounded-full bg-white/[0.06] backdrop-blur-xl border border-white/12 text-primary text-sm font-semibold hover:bg-white/10 transition-colors no-select">Go live again</button>
              <button onClick={() => router.push('/dashboard/earnings')} className="flex-1 min-h-[48px] py-3 rounded-full bg-white/[0.06] backdrop-blur-xl border border-white/12 text-primary text-sm font-medium hover:bg-white/10 transition-colors">Earnings</button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
