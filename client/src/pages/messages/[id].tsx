import Head from 'next/head';
import { goBack } from '@/lib/back';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Fragment, useState, useEffect, useRef, type CSSProperties } from 'react';
import { ArrowUp, ChevronLeft, Ellipsis, Flag, Gift, Keyboard, Phone, PhoneMissed, Plus, Smile, UserRound, Video } from 'lucide-react';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import { ShowMessageCard, findShowLink, useLinkedShow } from '@/components/messages/ShowMessageCard';
import { HaloGlyph } from '@/components/plus/PlusGlyphs';
import { EmptyLine } from '@/components/ui/EmptyLine';
import { Face } from '@/components/ui/Face';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { Row } from '@/components/ui/Row';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { giftWords } from '@/lib/liveEffects/catalog';
import { connectSocket } from '@/utils/socket';
import { startCall, type CallKind } from '@/lib/calls';
import { personHue, type Hue } from '@/lib/hue';
import { firstName } from '@/lib/shows';

import { authHeaders, fetchWithTimeout } from '@/utils/api';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Curated quick-emoji rows: native glyphs, no library.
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

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** "Today, 2:04 PM", "Yesterday, ...", "Friday, ...", "Dec 4, ..." */
function dayLine(iso: string): string {
  const d = new Date(iso);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(d)) / 86_400_000);
  const day =
    days <= 0 ? 'Today'
    : days === 1 ? 'Yesterday'
    : days < 7 ? d.toLocaleDateString(undefined, { weekday: 'long' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return `${day}, ${clock(iso)}`;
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
  const [showAdd, setShowAdd] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [note, setNote] = useState('');
  /** The message whose time is showing. */
  const [timeOf, setTimeOf] = useState<string | null>(null);
  // Whether I may ring this person, and the reason shown when I may not.
  const [callRule, setCallRule] = useState<Record<CallKind, { allowed: boolean; reason: string | null }> | null>(null);
  // The other party's public creator record: the gift row only exists when
  // there is somewhere for the money to land.
  const [otherCreator, setOtherCreator] = useState<{ creatorId: string; live: boolean; liveStreamId?: string } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'offline'>('loading');
  const [myUserId, setMyUserId] = useState('');
  const [myHue, setMyHue] = useState<Hue>('plum');
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const nearEnd = useRef(true);
  const reload = useRef<() => void>(() => {});
  const view = useVisibleHeight();

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (stored) try { const u = JSON.parse(stored); setMyUserId(u.id); setMyHue(personHue(u.username)); } catch {}
  }, []);

  // Fetch messages
  useEffect(() => {
    if (!conversationId) return;
    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }

    // One request at a time: a slow answer must not let the 5-second poll
    // stack more requests behind it.
    let inFlight = false;
    let gone = false;
    function fetchMessages() {
      if (inFlight || gone) return;
      inFlight = true;
      fetchWithTimeout(`${API_URL}/api/messages/${conversationId}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(async r => {
          if (r.status === 404) { gone = true; setStatus('missing'); return; }
          if (!r.ok) throw new Error(String(r.status));
          const d = await r.json();
          if (d?.messages) setMessages(d.messages);
          if (d?.otherUser) setOtherUser(d.otherUser);
          setStatus('ready');
        })
        .catch(() => setStatus(s => (s === 'loading' ? 'offline' : s)))
        .finally(() => { inFlight = false; });
    }
    reload.current = () => { setStatus('loading'); fetchMessages(); };

    fetchMessages();
    // Realtime: a new message lands the moment it is sent. Refetching (rather
    // than appending) also marks it read on the server. Polling stays as the
    // fallback for a dropped socket.
    const socket = connectSocket(token);
    const onDm = (p: { conversationId: string }) => {
      if (p.conversationId === conversationId) fetchMessages();
    };
    socket.on('dm:new', onDm);
    const poll = setInterval(fetchMessages, 5000);
    return () => {
      socket.off('dm:new', onDm);
      clearInterval(poll);
    };
  }, [conversationId, router]);

  // Resolve the other party's creator profile once we know who they are.
  useEffect(() => {
    if (!otherUser?.username) { setOtherCreator(null); return; }
    let cancelled = false;
    fetch(`${API_URL}/api/users/profile/${encodeURIComponent(otherUser.username)}`, { headers: authHeaders() })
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
      .then(d => {
        if (cancelled || !d) return;
        const audio = { allowed: !!d.allowed, reason: d.reason || null };
        setCallRule({ audio, video: d.video ?? audio });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [otherUser?.id, theirTexts > 0]);

  function say(words: string, ms = 3500) {
    setNote(words);
    setTimeout(() => setNote(n => (n === words ? '' : n)), ms);
  }

  function call(kind: CallKind) {
    if (!otherUser) return;
    const rule = callRule?.[kind];
    if (rule && !rule.allowed) {
      say(rule.reason || "You can't call this person yet.");
      return;
    }
    startCall(otherUser, kind);
  }

  // Stay at the newest message, unless the person has scrolled up to read.
  // Watching the list's size also covers posters that load late, the keyboard
  // and the emoji rows.
  const scrollToEnd = () => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; };
  useEffect(() => {
    if (!scrollRef.current || !listRef.current) return;
    const ro = new ResizeObserver(() => { if (nearEnd.current) scrollToEnd(); });
    ro.observe(scrollRef.current);
    ro.observe(listRef.current);
    return () => ro.disconnect();
  }, []);

  // The field grows with what is written, up to five lines.
  useEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    el.style.height = '48px';
    el.style.height = `${Math.min(136, Math.max(48, el.scrollHeight))}px`;
  }, [text]);

  async function handleSend() {
    if (!text.trim() || sending || !conversationId) return;
    setSending(true);
    setSendError('');

    const token = localStorage.getItem('token');
    if (!token) { router.push('/auth/login'); return; }

    // Recipient comes from the conversation itself (server-provided), never
    // inferred from the message list, which fails when every message is mine.
    const recipientId = otherUser?.id || messages.find(m => m.senderId !== myUserId)?.senderId;
    if (!recipientId) {
      setSendError("This conversation didn't load. Go back and open it again.");
      setSending(false);
      return;
    }

    const words = text.trim();
    try {
      const res = await fetch(`${API_URL}/api/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipientId, content: words }),
      });
      if (res.ok) {
        const data = await res.json();
        nearEnd.current = true;
        setMessages(prev => (prev.some(m => m.id === data.message.id) ? prev : [...prev, data.message]));
        // Anything typed while it was sending stays.
        setText(t => (t.trim() === words ? '' : t));
        setShowEmoji(false);
      } else {
        // 4xx answers say why (blocked, too long); anything else is ours.
        const data = res.status < 500 ? await res.json().catch(() => null) : null;
        setSendError(data?.error?.message || "Message didn't send. Try again.");
      }
    } catch {
      setSendError("Message didn't send. Check your connection and try again.");
    }
    setSending(false);
  }

  const name = otherUser?.displayName || '';
  const first = name ? firstName(name) : '';
  const frame: CSSProperties = view.keyboard ? { top: view.offsetTop, height: view.height, bottom: 'auto' } : {};
  const profileHref = otherUser ? `/profile/${otherUser.username}` : '#';

  return (
    <>
      <Head><title>{`${name || 'Messages'} - Be With Me`}</title></Head>
      <div className="fixed inset-0 flex flex-col bg-ground text-primary" style={frame}>
        {/* ─── Header ─── */}
        <header className="flex-none safe-area-pt">
          <div className="mx-auto flex h-[60px] max-w-[630px] items-center px-1.5">
            <button type="button" onClick={() => goBack('/messages')} aria-label="Back to messages" className="top-action flex-none">
              <ChevronLeft className="h-[26px] w-[26px]" strokeWidth={1.9} />
            </button>
            {otherUser ? (
              <Link href={profileHref} className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-[90ms] active:opacity-60">
                <Face hueKey={otherUser.username} name={name} src={otherUser.avatarUrl} size={36} />
                <h1 className="t-name min-w-0 truncate">{name}</h1>
              </Link>
            ) : <span className="flex-1" />}
            {otherUser && (
              <div className="flex flex-none items-center">
                <button type="button" onClick={() => call('audio')} aria-label={`Voice call ${name}`} aria-disabled={callRule?.audio.allowed === false} className={`top-action ${callRule?.audio.allowed === false ? '!text-tertiary' : ''}`}>
                  <Phone className="h-[22px] w-[22px]" strokeWidth={1.9} />
                </button>
                <button type="button" onClick={() => call('video')} aria-label={`Video call ${name}`} aria-disabled={callRule?.video.allowed === false} className={`top-action ${callRule?.video.allowed === false ? '!text-tertiary' : ''}`}>
                  <Video className="h-6 w-6" strokeWidth={1.9} />
                </button>
                <button type="button" onClick={() => setShowMore(true)} aria-label="More" className="top-action">
                  <Ellipsis className="h-6 w-6" strokeWidth={1.9} />
                </button>
              </div>
            )}
          </div>
        </header>

        {/* ─── Messages ─── */}
        <div
          ref={scrollRef}
          onScroll={(e) => { const el = e.currentTarget; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div ref={listRef} aria-live="polite" className="mx-auto flex min-h-full max-w-[630px] flex-col justify-end px-4 pb-3 pt-4">
            {status === 'missing' && (
              <EmptyLine className="mb-auto" title="This conversation isn't here." detail="It may have been removed." action={{ label: 'All messages', href: '/messages' }} />
            )}
            {status === 'offline' && (
              <EmptyLine className="mb-auto" title="Can't reach Be With Me." detail="Your messages are safe. Try again." action={{ label: 'Try again', onClick: () => reload.current() }} />
            )}
            {status === 'ready' && messages.length === 0 && otherUser && (
              <EmptyLine className="mb-auto" title={`Say hello to ${first}.`} detail="Nothing has been sent yet." />
            )}

            {messages.map((msg, i) => {
              const prev = messages[i - 1];
              const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(msg.createdAt).toDateString();
              const isMe = msg.senderId === myUserId;
              return (
                <Fragment key={msg.id}>
                  {newDay && <p className={`text-center text-label font-normal text-tertiary ${prev ? 'mt-6' : ''} mb-1`}>{dayLine(msg.createdAt)}</p>}
                  {msg.type === 'call' ? (
                    <CallLine msg={msg} isMe={isMe} />
                  ) : (
                    <Bubble
                      msg={msg}
                      isMe={isMe}
                      hue={myHue}
                      // Two in a row from one person sit closer together.
                      close={!newDay && prev?.senderId === msg.senderId && prev.type !== 'call'}
                      showTime={timeOf === msg.id}
                      onTap={() => setTimeOf(t => (t === msg.id ? null : msg.id))}
                    />
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        {/* ─── Composer ─── */}
        {status !== 'missing' && (
          <div className="flex-none bg-ground" style={{ paddingBottom: view.keyboard ? 8 : 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}>
            <div className="mx-auto max-w-[630px] px-2 pt-2">
              {note && <p role="status" className="px-3 pb-2 text-center text-body text-secondary">{note}</p>}
              {sendError && <p id="send-error" role="alert" className="px-3 pb-2 text-body text-live">{sendError}</p>}
              {showEmoji && (
                <div className="mb-2 rounded-2xl bg-ink-900 p-1.5">
                  {EMOJI_ROWS.map((row, i) => (
                    <div key={i} className="grid grid-cols-8">
                      {row.map(e => (
                        <button key={e} type="button" onClick={() => setText(t => t + e)} aria-label={`Add ${e}`} className="flex h-11 items-center justify-center text-2xl leading-none active:opacity-60">
                          {e}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); handleSend(); }}>
                <button
                  type="button"
                  onClick={() => (showEmoji ? (setShowEmoji(false), fieldRef.current?.focus()) : setShowAdd(true))}
                  aria-label={showEmoji ? 'Back to the keyboard' : 'Add a gift, a membership or an emoji'}
                  className="top-action my-0.5 flex-none"
                >
                  {showEmoji ? <Keyboard className="h-6 w-6" strokeWidth={1.9} /> : <Plus className="h-[26px] w-[26px]" strokeWidth={1.9} />}
                </button>
                <label htmlFor="message" className="sr-only">{name ? `Message ${name}` : 'Message'}</label>
                <textarea
                  id="message"
                  ref={fieldRef}
                  rows={1}
                  value={text}
                  maxLength={2000}
                  enterKeyHint="send"
                  onChange={e => { setText(e.target.value); if (sendError) setSendError(''); }}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); handleSend(); } }}
                  placeholder={first ? `Message ${first}` : 'Message'}
                  aria-describedby={sendError ? 'send-error' : undefined}
                  className="scrollbar-hide h-12 min-w-0 flex-1 resize-none rounded-[24px] bg-ink-900 px-[18px] py-[13px] text-chat text-primary placeholder:text-secondary focus-visible:outline-offset-0"
                />
                <button
                  type="submit"
                  // Keep the keyboard up after a send.
                  onPointerDown={(e) => { if (document.activeElement === fieldRef.current) e.preventDefault(); }}
                  disabled={!text.trim() || sending}
                  aria-busy={sending || undefined}
                  aria-label={sending ? 'Sending' : 'Send message'}
                  className="q-btn q-btn-gold !h-12 !w-12 flex-none !p-0"
                >
                  <ArrowUp className="h-6 w-6" strokeWidth={2.1} />
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ─── What the plus opens ─── */}
        <GlassBottomSheet open={showAdd} onClose={() => setShowAdd(false)} title={first ? `Send ${first} something` : 'Send something'}>
          {otherCreator && (
            <Row leading={<Gift className="h-6 w-6 flex-none" strokeWidth={1.9} />} title="A gift" onClick={() => { setShowAdd(false); setShowGift(true); }} />
          )}
          {otherUser && (
            <Row leading={<HaloGlyph size={24} glow={false} />} title="A membership" detail="A month or more of Plus" href={`/gift/plus?to=${encodeURIComponent(otherUser.username)}`} />
          )}
          <Row leading={<Smile className="h-6 w-6 flex-none" strokeWidth={1.9} />} title="An emoji" onClick={() => { setShowAdd(false); setShowEmoji(true); }} />
        </GlassBottomSheet>

        <GlassBottomSheet open={showMore} onClose={() => setShowMore(false)} title={name}>
          <Row leading={<UserRound className="h-6 w-6 flex-none" strokeWidth={1.9} />} title="See profile" href={profileHref} />
          <Row leading={<Flag className="h-6 w-6 flex-none" strokeWidth={1.9} />} title="Report or block" onClick={() => { setShowMore(false); setShowReport(true); }} />
        </GlassBottomSheet>

        {otherUser && (
          <ReportSheet
            open={showReport}
            onClose={() => setShowReport(false)}
            targetUserId={otherUser.id}
            targetName={otherUser.username}
            onBlocked={() => router.replace('/messages')}
          />
        )}

        {otherCreator && otherUser && (
          <OffStageGiftSheet
            open={showGift}
            onClose={() => setShowGift(false)}
            creatorId={otherCreator.creatorId}
            creatorUserId={otherUser.id}
            creatorName={otherUser.displayName} creatorUsername={otherUser.username}
            creatorAvatarUrl={otherUser.avatarUrl}
            surface="dm"
            conversationId={String(conversationId || '')}
            isLive={otherCreator.live}
            liveStreamId={otherCreator.liveStreamId}
            onSent={({ giftType }) => say(`You sent ${giftWords(giftType, 1)}`, 3000)}
          />
        )}
      </div>
    </>
  );
}

/** A call log line reads from where you sit: the caller's unanswered ring is
 *  "No answer", the other side's is "Missed". */
function CallLine({ msg, isMe }: { msg: Message; isMe: boolean }) {
  const unanswered = /^(Missed|Declined)/.test(msg.content);
  const text = unanswered && isMe ? msg.content.replace(/^Missed/, 'No answer:') : msg.content;
  const Icon = unanswered ? PhoneMissed : /video/i.test(msg.content) ? Video : Phone;
  const missed = /^Missed/.test(msg.content) && !isMe;
  return (
    <p className={`flex items-center justify-center gap-2 py-3 text-body ${missed ? 'text-live' : 'text-secondary'}`}>
      <Icon aria-hidden className="h-4 w-4 flex-none" strokeWidth={1.9} />
      <span>{text}, {clock(msg.createdAt)}</span>
    </p>
  );
}

function Bubble({ msg, isMe, hue, close, showTime, onTap }: { msg: Message; isMe: boolean; /** Your own color: your messages stand on it. */ hue: Hue; close: boolean; showTime: boolean; onTap: () => void }) {
  const link = findShowLink(msg.content);
  const linked = useLinkedShow(link?.id);
  const card = link && linked ? linked : null;
  // While the show loads, or if it can't be drawn, the message is what was sent.
  const words = card ? [link!.before, link!.after].filter(Boolean).join('\n') : msg.content;
  const look = `max-w-[78%] rounded-[22px] px-4 py-[11px] text-left text-[17px] leading-[23px] [overflow-wrap:anywhere] whitespace-pre-line ${
    isMe ? 'on-field' : 'bg-ink-800 text-primary'
  }`;
  return (
    <div data-hue={isMe ? hue : undefined} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} ${close ? 'mt-1' : 'mt-2'}`}>
      {link && !card ? (
        <div className={look}>
          {link.before && <>{link.before}{' '}</>}
          <Link href={`/class/${link.id}`} className="underline underline-offset-2">{link.link}</Link>
          {link.after && <>{' '}{link.after}</>}
        </div>
      ) : words ? (
        <button type="button" onClick={onTap} aria-expanded={showTime} className={`${look} !select-text`}>{words}</button>
      ) : null}
      {card && (
        <div className={`w-[280px] max-w-full ${words ? 'mt-1' : ''}`}>
          <ShowMessageCard show={card.show} endedAt={card.endedAt} sent={isMe} />
        </div>
      )}
      {showTime && <span className="mt-1 px-2 text-label font-normal text-tertiary">{clock(msg.createdAt)}</span>}
    </div>
  );
}
