import Head from 'next/head';
import { goBack } from '@/lib/back';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Send, Loader2, Smile, Gift, Phone, PhoneMissed, Video } from 'lucide-react';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import { HaloGlyph } from '@/components/plus/PlusGlyphs';
import { getGift } from '@/lib/liveEffects/catalog';
import { connectSocket } from '@/utils/socket';
import { startCall, type CallKind } from '@/lib/calls';

import { fetchWithTimeout } from '@/utils/api';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Curated quick-emoji rows — native glyphs, no library. Ordered by chat energy.
const EMOJI_ROWS: string[][] = [
  ['😂', '🤣', '😍', '🥰', '😘', '😎', '🥹', '😭'],
  ['❤️', '💜', '🔥', '✨', '💯', '🎉', '👑', '💎'],
  ['👍', '🙌', '👏', '🤝', '💪', '🫶', '🙏', '👀'],
  ['😅', '😉', '🤩', '😏', '🤔', '😴', '🥳', '😇'],
  ['🎁', '🌹', '💐', '🍀', '⭐', '🌙', '☀️', '🌈'],
  ['🎵', '🎮', '🍳', '🏋️', '🎨', '📚', '⚽', '💃'],
];

interface Message {
  id: string;
  content: string;
  senderId: string;
  /** "call" is a call log line written by the server. */
  type?: string;
  createdAt: string;
  sender: { id: string; username: string; displayName: string; avatarUrl: string | null };
}

export default function ChatPage() {
  const router = useRouter();
  const { id: conversationId } = router.query;
  const [messages, setMessages] = useState<Message[]>([]);
  const [otherUser, setOtherUser] = useState<Message['sender'] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [showGift, setShowGift] = useState(false);
  const [giftToast, setGiftToast] = useState('');
  // Whether I may ring this person, and the reason shown when I may not.
  const [callRule, setCallRule] = useState<{ allowed: boolean; reason: string | null } | null>(null);
  // The other party's public creator record — the gift affordance only exists
  // when there is somewhere for the money to land.
  const [otherCreator, setOtherCreator] = useState<{ creatorId: string; live: boolean; liveStreamId?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [myUserId, setMyUserId] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (stored) try { setMyUserId(JSON.parse(stored).id); } catch {}
  }, []);

  // Fetch messages
  useEffect(() => {
    if (!conversationId) return;
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }

    // One request at a time: a slow answer must not let the 5-second poll
    // stack more requests behind it.
    let inFlight = false;
    function fetchMessages() {
      if (inFlight) return;
      inFlight = true;
      fetchWithTimeout(`${API_URL}/api/messages/${conversationId}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          if (d?.messages) setMessages(d.messages);
          if (d?.otherUser) setOtherUser(d.otherUser);
        })
        .catch(() => {})
        .finally(() => { inFlight = false; setLoading(false); });
    }

    fetchMessages();
    // Realtime: a new message lands the moment it is sent. Refetching (rather
    // than appending) also marks it read on the server. Polling stays as the
    // fallback for a dropped socket.
    const socket = connectSocket(token);
    const onDm = (p: { conversationId: string }) => {
      if (p.conversationId === conversationId) fetchMessages();
    };
    socket.on('dm:new', onDm);
    pollRef.current = setInterval(fetchMessages, 5000);
    return () => {
      socket.off('dm:new', onDm);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [conversationId, router]);

  // Resolve the other party's creator profile once we know who they are.
  useEffect(() => {
    if (!otherUser?.username) { setOtherCreator(null); return; }
    let cancelled = false;
    fetch(`${API_URL}/api/users/profile/${encodeURIComponent(otherUser.username)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled || !d?.user) return;
        const cp = d.user.creatorProfile;
        // `isOnboarded` isn't in this payload today; treat only an explicit
        // false as "not set up" and let the gift route be the authority.
        if (d.user.isCreator && cp?.id && cp.isOnboarded !== false) {
          setOtherCreator({ creatorId: cp.id, live: !!d.liveStream, liveStreamId: d.liveStream?.id });
        } else {
          setOtherCreator(null);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [otherUser?.username]);

  // May I call them? Asked again when a message arrives, because their first
  // reply is what opens calling.
  const theirTexts = messages.filter(m => m.senderId !== myUserId && m.type !== 'call').length;
  useEffect(() => {
    if (!otherUser?.id) return;
    const token = localStorage.getItem('token');
    if (!token) return;
    let cancelled = false;
    fetch(`${API_URL}/api/calls/can-call/${otherUser.id}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d) setCallRule({ allowed: !!d.allowed, reason: d.reason || null }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [otherUser?.id, theirTexts > 0]);

  function call(kind: CallKind) {
    if (!otherUser) return;
    if (callRule && !callRule.allowed) {
      setGiftToast(callRule.reason || "You can't call this person yet.");
      setTimeout(() => setGiftToast(''), 3500);
      return;
    }
    startCall(otherUser, kind);
  }

  // Auto-scroll on new messages
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  async function handleSend() {
    if (!text.trim() || sending || !conversationId) return;
    setSending(true);
    setSendError('');

    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }

    // Recipient comes from the conversation itself (server-provided) — never
    // inferred from the message list, which fails when every message is mine.
    const recipientId = otherUser?.id || messages.find(m => m.senderId !== myUserId)?.senderId;
    if (!recipientId) {
      setSendError("Couldn't load this conversation — pull to refresh and try again.");
      setSending(false);
      return;
    }

    try {
      const res = await fetch(`${API_URL}/api/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipientId, content: text.trim() }),
      });
      if (res.ok) {
        const data = await res.json();
        setMessages(prev => [...prev, data.message]);
        setText('');
        setShowEmoji(false);
      } else {
        const data = await res.json().catch(() => null);
        setSendError(data?.error?.message || "Message didn't send — try again.");
      }
    } catch {
      setSendError('No connection — check your internet and try again.');
    }
    setSending(false);
  }

  return (
    <>
      <Head><title>{otherUser?.displayName || 'Chat'} - Be With Me</title></Head>
      <div className="fixed inset-0 celebration-canvas flex flex-col">

        {/* ─── Slim header ─── */}
        <div className="relative flex items-center gap-3 px-4 py-3 bg-ink-950/85 backdrop-blur-2xl safe-area-pt flex-shrink-0">
          <button
            onClick={() => goBack('/messages')}
            className="w-11 h-11 min-w-[44px] rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center hover:bg-white/10 active:scale-95 transition-all duration-150 no-select"
            aria-label="Back to messages"
          >
            <ArrowLeft className="w-4 h-4 text-white" />
          </button>

          {otherUser && (
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-11 h-11 rounded-full overflow-hidden bg-ink-800 ring-1 ring-brand-500/40 flex-shrink-0">
                {otherUser.avatarUrl ? (
                  <img src={otherUser.avatarUrl} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs font-bold text-primary">
                    {otherUser.displayName.charAt(0)}
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-white text-[15px] font-bold tracking-tight truncate">{otherUser.displayName}</p>
                <p className="text-tertiary text-[11px] tracking-wide">@{otherUser.username}</p>
              </div>
            </div>
          )}

          {otherUser && (
            <div className={`flex items-center gap-2 flex-shrink-0 ${callRule && !callRule.allowed ? 'opacity-40' : ''}`}>
              <button
                type="button"
                onClick={() => call('audio')}
                aria-label={`Voice call ${otherUser.displayName}`}
                className="w-11 h-11 min-w-[44px] rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center text-gold-400 hover:bg-white/10 active:scale-95 transition-all duration-150 no-select"
              >
                <Phone className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => call('video')}
                aria-label={`Video call ${otherUser.displayName}`}
                className="w-11 h-11 min-w-[44px] rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center text-gold-400 hover:bg-white/10 active:scale-95 transition-all duration-150 no-select"
              >
                <Video className="w-5 h-5" />
              </button>
            </div>
          )}

          {/* neon hairline seam */}
          <div
            className="pointer-events-none absolute bottom-0 inset-x-0 h-px bg-gradient-to-r from-brand-500/25 via-accent-violet/30 to-accent-cyan/25"
            aria-hidden
          />
        </div>

        {/* ─── Message thread ─── */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 space-y-3">
          {loading && (
            <div className="flex justify-center py-8">
              <div className="relative w-10 h-10 pointer-events-none" aria-hidden>
                <div className="absolute inset-0 rounded-full gradient-celebration opacity-30 blur-xl animate-glow-breathe" />
                <div className="absolute inset-1 rounded-full neon-hairline flex items-center justify-center animate-float">
                  <Loader2 className="w-3.5 h-3.5 text-brand-400 animate-spin" />
                </div>
              </div>
            </div>
          )}

          {messages.map(msg => {
            const isMe = msg.senderId === myUserId;
            if (msg.type === 'call') {
              // A call log line reads from where you sit: the caller's
              // unanswered ring is "No answer", the other side's is "Missed".
              const unanswered = /^(Missed|Declined)/.test(msg.content);
              const text = unanswered && isMe ? msg.content.replace(/^Missed/, 'No answer:') : msg.content;
              const Icon = unanswered ? PhoneMissed : /video/i.test(msg.content) ? Video : Phone;
              return (
                <div key={msg.id} className="flex justify-center">
                  <div className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
                    /^Missed/.test(msg.content) && !isMe ? 'border-live/40 bg-live/10 text-live' : 'border-white/10 bg-white/[0.05] text-secondary'
                  }`}>
                    <Icon className="w-3.5 h-3.5" />
                    <span>{text}</span>
                    <span className="font-normal opacity-60">
                      {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>
              );
            }
            return (
              <div key={msg.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[75%] px-4 py-2.5 rounded-2xl ${
                    isMe
                      ? 'rounded-br-sm text-ink-950'
                      : 'bg-white/[0.07] backdrop-blur-xl border border-white/10 text-white rounded-bl-sm'
                  }`}
                  style={isMe ? {
                    background: 'linear-gradient(135deg, #FFD98E 0%, #F5C044 48%, #EE9E28 100%)',
                    boxShadow: '0 4px 16px -4px rgba(245,176,68,0.4)',
                  } : undefined}
                >
                  <p className="text-sm leading-relaxed whitespace-pre-line">{msg.content}</p>
                  <p className={`text-[11px] mt-1 ${isMe ? 'text-ink-950/60' : 'text-decorative'}`}>
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* ─── Glass composer bar ─── */}
        <div className="flex-shrink-0 px-4 py-3 bg-ink-950/85 backdrop-blur-2xl border-t border-white/[0.08] safe-area-pb">
          {/* neon hairline top seam */}
          <div
            className="pointer-events-none absolute top-0 inset-x-0 h-px bg-gradient-to-r from-brand-500/20 via-accent-violet/25 to-accent-cyan/20"
            aria-hidden
          />
          {sendError && (
            <p className="text-live text-xs font-medium text-center mb-2">{sendError}</p>
          )}
          {showEmoji && (
            <div className="mb-2.5 rounded-2xl bg-white/[0.04] border border-white/10 p-2.5 space-y-1">
              {EMOJI_ROWS.map((row, i) => (
                <div key={i} className="flex justify-between">
                  {row.map(e => (
                    <button
                      key={e}
                      type="button"
                      onClick={() => setText(t => t + e)}
                      className="w-10 h-10 rounded-xl text-2xl leading-none flex items-center justify-center hover:bg-white/10 active:scale-90 transition-all no-select"
                    >
                      {e}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2.5">
            {otherCreator && (
              <button
                type="button"
                onClick={() => setShowGift(true)}
                aria-label={`Send a gift to ${otherUser?.displayName || 'this creator'}`}
                className="w-11 h-11 min-w-[44px] rounded-full flex items-center justify-center border border-accent-amber/30 bg-accent-amber/[0.10] text-accent-amber transition-all no-select hover:bg-accent-amber/[0.18]"
              >
                <Gift className="w-5 h-5" />
              </button>
            )}
            {/* Lane B4: gift a membership — the DM is where a gifted Plus lands,
                so it's also where the thought to send one shows up. */}
            {otherUser && (
              <Link
                href={`/gift/plus?to=${encodeURIComponent(otherUser.username)}`}
                aria-label={`Gift a membership to ${otherUser.displayName || otherUser.username}`}
                className="w-11 h-11 min-w-[44px] rounded-full flex items-center justify-center border border-gold-400/30 bg-gold-400/[0.08] text-gold-300 transition-all no-select hover:bg-gold-400/[0.16]"
              >
                <HaloGlyph size={18} glow={false} />
              </Link>
            )}
            <button
              type="button"
              onClick={() => setShowEmoji(v => !v)}
              aria-label="Emoji"
              className={`w-11 h-11 min-w-[44px] rounded-full flex items-center justify-center border transition-all no-select ${
                showEmoji
                  ? 'bg-brand-500/20 border-brand-400/50 text-brand-400'
                  : 'bg-white/[0.06] border-white/10 text-tertiary hover:text-primary'
              }`}
            >
              <Smile className="w-5 h-5" />
            </button>
            <input
              value={text}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSend()}
              placeholder="Say something…"
              className="flex-1 min-h-[44px] px-4 py-2.5 rounded-full bg-white/[0.06] border border-white/10 text-white text-sm placeholder-white/25 focus:outline-none focus:border-brand-500/50 focus:ring-1 focus:ring-brand-500/30 transition-all duration-200"
            />
            <motion.button
              whileTap={{ scale: 0.9 }}
              onClick={handleSend}
              disabled={!text.trim() || sending}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center disabled:opacity-30 transition-all duration-200 no-select"
              style={{
                background: 'linear-gradient(135deg, #F5C044 0%, #FF6A3D 100%)',
                boxShadow: text.trim() ? '0 0 16px rgba(245,176,68,0.45)' : 'none',
              }}
              aria-label="Send message"
            >
              <Send className="w-4 h-4 text-white" />
            </motion.button>
          </div>
        </div>

        {giftToast && (
          <div
            role="status"
            className="pointer-events-none absolute bottom-24 left-1/2 z-40 -translate-x-1/2 rounded-full border border-gold-400/35 bg-ink-950/90 px-4 py-2 text-[13px] font-semibold text-gold-400 backdrop-blur-xl"
          >
            {giftToast}
          </div>
        )}

        {otherCreator && otherUser && (
          <OffStageGiftSheet
            open={showGift}
            onClose={() => setShowGift(false)}
            creatorId={otherCreator.creatorId}
            creatorUserId={otherUser.id}
            creatorName={otherUser.displayName}
            creatorAvatarUrl={otherUser.avatarUrl}
            surface="dm"
            conversationId={String(conversationId || '')}
            isLive={otherCreator.live}
            liveStreamId={otherCreator.liveStreamId}
            onSent={({ giftType }) => {
              setGiftToast(`You sent a ${getGift(giftType).label}`);
              setTimeout(() => setGiftToast(''), 3000);
            }}
          />
        )}
      </div>
    </>
  );
}
