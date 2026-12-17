import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Send, Wifi, WifiOff, Crown, Star, Sparkles } from 'lucide-react';
import { useChatStore, ChatMessage } from '@/store/chatStore';
import { useStreamSocket } from '@/hooks/useSocket';
import { useAuthStore } from '@/store/authStore';
import { haptic } from '@/utils/native';
import { EventPulse } from '@/components/ui/EventPulse';
import { getGift } from '@/lib/liveEffects/catalog';
import { usePlus } from '@/lib/plus';
import PlusBadge from '@/components/plus/PlusBadge';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const LONG_PRESS_MS = 500;

const GIFT_CONFIG: Record<string, { emoji: string; name: string; tier: 'small' | 'mid' | 'big' }> = {
  heart:     { emoji: '❤️', name: 'Heart',     tier: 'small' },
  rose:      { emoji: '🌹', name: 'Rose',      tier: 'small' },
  outfit:    { emoji: '⭐', name: 'Star',      tier: 'mid' },
  spotlight: { emoji: '🔥', name: 'Spotlight', tier: 'mid' },
  crown:     { emoji: '👑', name: 'VIP Crown', tier: 'big' },
  halo:      { emoji: '😇', name: 'Halo',      tier: 'big' },
  diamond:   { emoji: '💎', name: 'Diamond',   tier: 'big' },
};

interface ChatOverlayProps {
  streamId: string;
  sidebar?: boolean;
  /** username → expiry ms. A Halo buys 60s of a gold ring on your avatar. */
  haloRings?: Record<string, number>;
}

export function ChatOverlay({ streamId, sidebar, haloRings }: ChatOverlayProps) {
  const [input, setInput] = useState('');
  const [pinNotice, setPinNotice] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  // Login/signup persist the token to localStorage but don't always hydrate the
  // auth store, so fall back to it — otherwise chat shows "Log in to chat" and
  // never connects for genuinely logged-in users.
  const storeToken = useAuthStore((s) => s.token);
  const storeUser = useAuthStore((s) => s.user);
  const token = storeToken || (typeof window !== 'undefined' ? localStorage.getItem('token') : null);
  const messages = useChatStore((s) => s.messages);
  const isConnected = useChatStore((s) => s.isConnected);
  const { sendMessage: socketSend } = useStreamSocket(streamId, token);
  const { plus } = usePlus();

  // Who am I — the store may not be hydrated yet, so fall back to the snapshot.
  const myUsername =
    storeUser?.username ||
    (() => {
      if (typeof window === 'undefined') return '';
      try { return JSON.parse(localStorage.getItem('user') || '{}')?.username || ''; } catch { return ''; }
    })();

  // Auto-scroll only if user is near the bottom (within 100px)
  // Prevents snapping away when user is reading old messages
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    if (isNearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    if (!pinNotice) return;
    const t = setTimeout(() => setPinNotice(''), 3200);
    return () => clearTimeout(t);
  }, [pinNotice]);

  /** Plus members hold their own message to put it at the top for 60 seconds. */
  const pinMessage = useCallback(
    async (msg: ChatMessage) => {
      if (!token || !plus) return;
      haptic('medium');
      try {
        const res = await fetch(`${API_URL}/api/streams/${streamId}/pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ messageId: msg.id }),
        });
        if (res.ok) return; // the `chat:pinned` broadcast renders it
        const data = await res.json().catch(() => null);
        const code = data?.code || data?.error?.code;
        setPinNotice(
          code === 'PIN_QUOTA'
            ? "You've used today's pin"
            : data?.error?.message || 'That message could not be pinned'
        );
      } catch {
        setPinNotice('That message could not be pinned');
      }
    },
    [plus, streamId, token]
  );

  const sendMessage = () => {
    if (!input.trim() || !token) return;
    haptic('light');
    socketSend(input.trim());
    setInput('');
  };

  const bubbleProps = {
    me: myUsername,
    canPin: plus,
    onPin: pinMessage,
    haloRings,
  };

  // ─── Sidebar mode (desktop chat panel) ───
  if (sidebar) {
    return (
      <div className="flex flex-col flex-1 min-h-0">
        <div className="px-4 py-2 border-b border-white/5 flex items-center gap-2">
          {/* EventPulse keyed on messages.length → the connection pill emits
              a quick warm ring every time a new message arrives. Gives the
              chat header kinetic feedback even when the user is scrolled
              away from the latest. */}
          <EventPulse
            trigger={messages.length}
            color={isConnected ? '#22c55e' : '#6b7280'}
            spread={5}
            className="inline-flex"
          >
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/5 px-2 py-0.5">
              {isConnected ? (
                <><Wifi className="w-3 h-3 text-green-400" /><span className="text-[11px] text-green-400">Live Chat</span></>
              ) : (
                <><WifiOff className="w-3 h-3 text-gray-500" /><span className="text-[11px] text-gray-500">Connecting...</span></>
              )}
            </span>
          </EventPulse>
        </div>
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-2">
          {messages.length === 0 && (
            <p className="text-gray-600 text-sm text-center py-8">No messages yet. Say hi!</p>
          )}
          {messages.map((msg) => (
            <MessageBubble key={msg.id} msg={msg} mode="sidebar" {...bubbleProps} />
          ))}
        </div>
        {pinNotice && (
          <p role="status" className="px-4 pb-1 text-[11px] font-semibold text-gold-300">{pinNotice}</p>
        )}
        <div className="p-4 border-t border-white/5">
          {!token ? (
            <p className="text-gray-500 text-sm text-center">Log in to chat</p>
          ) : (
            <div className="flex gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
                placeholder="Say something..."
                maxLength={500}
                className="flex-1 bg-white/5 rounded-2xl px-4 py-2.5 text-sm text-white placeholder-gray-600
                           focus:outline-none focus:ring-1 focus:ring-brand-500/50"
              />
              <motion.button
                whileTap={{ scale: 0.9 }}
                onClick={sendMessage}
                className="w-10 h-10 rounded-2xl bg-brand-500 flex items-center justify-center hover:bg-brand-600 transition-colors"
              >
                <Send className="w-4 h-4 text-white" />
              </motion.button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ─── Mobile overlay mode ───
  return (
    <div>
      <div ref={scrollRef} className="space-y-1.5 mb-3">
        <AnimatePresence initial={false}>
          {messages.slice(-8).map((msg) => (
            <MessageBubble key={msg.id} msg={msg} mode="overlay" {...bubbleProps} />
          ))}
        </AnimatePresence>
      </div>
      {pinNotice && (
        <p role="status" className="mb-2 text-[11px] font-semibold text-gold-300">{pinNotice}</p>
      )}
      {token ? (
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
            placeholder="Say something..."
            maxLength={500}
            className="flex-1 bg-white/10 text-white placeholder-white/30 rounded-full px-4 py-2.5 text-sm
                       focus:outline-none focus:ring-1 focus:ring-brand-500/50 backdrop-blur-md"
          />
          <motion.button
            whileTap={{ scale: 0.9 }}
            onClick={sendMessage}
            className="w-10 h-10 rounded-full bg-brand-500 flex items-center justify-center flex-shrink-0"
          >
            <Send className="w-4 h-4 text-white" />
          </motion.button>
        </div>
      ) : (
        <p className="text-decorative text-xs text-center py-1">Log in to chat</p>
      )}
    </div>
  );
}

// ─── Message Bubble Component ───

interface BubbleProps {
  msg: ChatMessage;
  mode: 'sidebar' | 'overlay';
  me?: string;
  canPin?: boolean;
  onPin?: (msg: ChatMessage) => void;
  haloRings?: Record<string, number>;
}

function MessageBubble({ msg, mode, me, canPin, onPin, haloRings }: BubbleProps) {
  const pressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMine = !!me && msg.username === me;
  const pinnable = !!canPin && isMine && msg.type !== 'system' && msg.role !== 'SYSTEM';
  const haloed = !!msg.username && !!haloRings?.[msg.username] && haloRings[msg.username] > Date.now();

  const holdHandlers = pinnable
    ? {
        onPointerDown: () => {
          if (pressRef.current) clearTimeout(pressRef.current);
          pressRef.current = setTimeout(() => onPin?.(msg), LONG_PRESS_MS);
        },
        onPointerUp: () => { if (pressRef.current) clearTimeout(pressRef.current); },
        onPointerLeave: () => { if (pressRef.current) clearTimeout(pressRef.current); },
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
        title: 'Hold to pin for 60 seconds',
      }
    : {};

  // Gift message — bold animated card
  if (msg.type === 'gift') {
    const catalogGift = getGift(msg.giftType || '');
    const gift =
      GIFT_CONFIG[msg.giftType || ''] ||
      { emoji: catalogGift.emoji, name: catalogGift.label, tier: 'small' as const };
    const isHalo = msg.giftType === 'halo';
    const isBig = gift.tier === 'big';
    const isMid = gift.tier === 'mid';
    const doubled = (msg as any).scoreMultiplier === 2;
    const quantity = Number((msg as any).quantity) || 1;

    // Style tiers: big gifts (crown/diamond) get full-width glow, mid get accent, small get subtle.
    // A Halo is gold and nothing else is — that's the whole point of it.
    const bgClass = isHalo
      ? 'bg-[linear-gradient(90deg,rgba(255,217,142,0.18),transparent)] border-gold-400/45'
      : isBig
        ? 'bg-gradient-to-r from-amber-500/30 via-yellow-500/20 to-amber-500/30 border-amber-400/40'
        : isMid
          ? 'bg-gradient-to-r from-amber-500/20 to-orange-500/15 border-amber-500/25'
          : 'bg-amber-500/10 border-amber-500/15';

    if (mode === 'overlay') {
      return (
        <motion.div
          initial={{ opacity: 0, x: -30, scale: 0.9 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 20 }}
          transition={{ type: 'spring', damping: 15, stiffness: 200 }}
          className={`rounded-2xl px-3 py-2 border backdrop-blur-sm ${bgClass} ${isBig ? 'max-w-[95%]' : 'max-w-[90%]'}`}
        >
          <div className="flex items-center gap-2">
            <span className={isBig ? 'text-2xl' : isMid ? 'text-xl' : 'text-lg'}>{gift.emoji}</span>
            <div className="flex-1 min-w-0">
              {(msg as any).plus && <PlusBadge size="sm" className="mr-1" />}
              <span className={`font-extrabold ${isBig ? 'text-sm text-amber-200' : 'text-xs text-amber-300'}`}>
                {msg.displayName}
              </span>
              <span className={`${isBig ? 'text-xs text-amber-100' : 'text-[11px] text-amber-200/70'} ml-1`}>
                sent {gift.name}
                {quantity > 1 ? ` ×${quantity}` : ''} · {(msg.threads || 0).toLocaleString()}
              </span>
              {doubled && (
                <span className="ml-1 rounded bg-gold-400 px-1 py-0.5 text-[11px] font-extrabold leading-none text-ink-950">
                  ×2
                </span>
              )}
            </div>
          </div>
          {msg.content && (
            <p className="text-secondary text-[11px] mt-0.5 pl-9 italic">{msg.content}</p>
          )}
        </motion.div>
      );
    }

    // Sidebar gift
    return (
      <div className={`rounded-xl px-3 py-2 border ${bgClass}`}>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={isBig ? 'text-xl' : 'text-lg'}>{gift.emoji}</span>
          {(msg as any).plus && <PlusBadge size="sm" />}
          <span className={`font-bold ${isBig ? 'text-sm text-amber-200' : 'text-xs text-amber-300'}`}>
            {msg.displayName}
          </span>
          <span className="text-amber-200/60 text-[11px]">
            sent {gift.name}
            {quantity > 1 ? ` ×${quantity}` : ''} · {(msg.threads || 0).toLocaleString()}
          </span>
          {doubled && (
            <span className="rounded bg-gold-400 px-1 py-0.5 text-[11px] font-extrabold leading-none text-ink-950">
              ×2
            </span>
          )}
        </div>
        {msg.content && <p className="text-tertiary text-[11px] mt-0.5 pl-8 italic">{msg.content}</p>}
      </div>
    );
  }

  // System message
  if (msg.type === 'system' || msg.role === 'SYSTEM') {
    if (mode === 'overlay') {
      return (
        <motion.div
          initial={{ opacity: 0, x: -10 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0 }}
          className="text-decorative text-[11px] pl-1"
        >
          {msg.content}
        </motion.div>
      );
    }
    return (
      <div className="text-decorative text-xs italic">{msg.content}</div>
    );
  }

  // Regular text message
  if (mode === 'overlay') {
    return (
      <motion.div
        initial={{ opacity: 0, x: -20 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        {...holdHandlers}
        className="inline-flex items-start gap-1.5 bg-black/30 backdrop-blur-sm rounded-2xl px-3 py-1.5 max-w-[85%]"
      >
        {/* Avatar */}
        {msg.avatarUrl && (
          <img
            src={msg.avatarUrl}
            alt=""
            className="w-7 h-7 rounded-full mt-0.5 flex-shrink-0"
            style={haloed ? { boxShadow: '0 0 0 1.5px #FFD98E, 0 0 14px rgba(245,192,68,.9)' } : undefined}
          />
        )}
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1 flex-wrap">
            {/* The gold tile is the ONE thing that comes before a name. */}
            {(msg as any).plus && <PlusBadge size="sm" />}
            <span className={`font-bold text-sm whitespace-nowrap ${nameColor(msg.role)}`}>
              {msg.displayName}
            </span>
            <BadgeTag role={msg.role} badge={msg.badge} />
            <FlairTags club={(msg as any).club} level={(msg as any).level} />
          </span>
          <span className="text-sm text-primary ml-1">{msg.content}</span>
        </div>
      </motion.div>
    );
  }

  // Sidebar text message
  return (
    <div className="animate-slide-up flex items-start gap-2" {...holdHandlers}>
      {msg.avatarUrl && (
        <img
          src={msg.avatarUrl}
          alt=""
          className="w-6 h-6 rounded-full mt-0.5 flex-shrink-0"
          style={haloed ? { boxShadow: '0 0 0 1.5px #FFD98E, 0 0 14px rgba(245,192,68,.9)' } : undefined}
        />
      )}
      <div>
        <span className="inline-flex items-center gap-1">
          {(msg as any).plus && <PlusBadge size="sm" />}
          <span className={`font-semibold text-sm ${nameColor(msg.role)}`}>{msg.displayName}</span>
          <BadgeTag role={msg.role} badge={msg.badge} />
          <FlairTags club={(msg as any).club} level={(msg as any).level} />
        </span>
        <span className="text-sm text-gray-300 ml-2">{msg.content}</span>
      </div>
    </div>
  );
}

// ─── Badge Component ───

// Fan-club + wealth-level chips — status must be visible to be worth having
function FlairTags({ club, level }: { club?: boolean; level?: number }) {
  return (
    <>
      {club && (
        <span className="px-1 py-0.5 rounded text-[11px] font-bold bg-brand-500/15 text-brand-300 leading-none">
          ⚡CLUB
        </span>
      )}
      {(level || 0) >= 1 && (
        <span className="px-1 py-0.5 rounded text-[11px] font-bold bg-accent-amber/15 text-accent-amber leading-none">
          Lv{level}
        </span>
      )}
    </>
  );
}

function BadgeTag({ role, badge }: { role: string; badge?: string | null }) {
  // Creator badge always takes priority
  if (role === 'CREATOR') {
    return <span className="px-1 py-0.5 rounded text-[11px] font-bold bg-brand-500/20 text-brand-400 leading-none">HOST</span>;
  }
  if (role === 'MODERATOR') {
    return <span className="px-1 py-0.5 rounded text-[11px] font-bold bg-green-500/20 text-green-400 leading-none">MOD</span>;
  }

  // Subscription badges
  if (badge === 'INNER_CIRCLE') {
    return (
      <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[11px] font-bold bg-amber-500/20 text-amber-400 leading-none">
        <Sparkles className="w-2 h-2" />IC
      </span>
    );
  }
  if (badge === 'VIP') {
    return (
      <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[11px] font-bold bg-violet-500/20 text-violet-400 leading-none">
        <Crown className="w-2 h-2" />VIP
      </span>
    );
  }
  if (badge === 'SUPPORTER') {
    // Tier discipline: supporter = cyan, VIP = violet, Inner Circle = amber.
    return (
      <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[11px] font-bold bg-accent-cyan/15 text-accent-cyan leading-none">
        <Star className="w-2 h-2" />SUP
      </span>
    );
  }

  return null;
}

function nameColor(role: string): string {
  switch (role) {
    case 'CREATOR': return 'text-brand-500';
    case 'MODERATOR': return 'text-green-400';
    default: return 'text-gray-400';
  }
}
