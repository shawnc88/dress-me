import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChatStore, type ChatMessage } from '@/store/chatStore';
import { useStreamSocket } from '@/hooks/useSocket';
import { useAuthStore } from '@/store/authStore';
import { getStoredUser } from '@/utils/authUser';
import { haptic } from '@/utils/native';
import { usePlus } from '@/lib/plus';
import { giftWords } from '@/lib/liveEffects/catalog';
import PlusBadge from '@/components/plus/PlusBadge';
import { GiftArt } from '@/components/gift/GiftArt';
import { Face } from '@/components/ui/Face';

const HOLD_MS = 500;

interface RoomChatProps {
  streamId: string;
  /** Only this person is marked Host. */
  hostUsername: string;
  /** username -> expiry ms. A Halo gift buys 60 s of a gold ring. */
  haloRings?: Record<string, number>;
  /** Give it a height or flex-1 min-h-0: the list scrolls inside. */
  className?: string;
}

/**
 * The room's messages. Owns the chat connection, so mount it ONCE per screen
 * and keep it mounted while the keyboard or gifts are open (hide it with CSS):
 * unmounting leaves the room and clears the list. <RoomComposer> sends.
 */
export function RoomChat({ streamId, hostUsername, haloRings, className = '' }: RoomChatProps) {
  const storeToken = useAuthStore((s) => s.token);
  const storeUser = useAuthStore((s) => s.user);
  const raw = useChatStore((s) => s.messages);
  useStreamSocket(streamId, storeToken); // falls back to the saved token itself
  const { plus } = usePlus();
  const [saved, setSaved] = useState<string>('');
  useEffect(() => setSaved(getStoredUser()?.username || ''), []);
  const me = storeUser?.username || saved;

  // History is sent again after a dropped connection: keep one of each.
  const messages = useMemo(() => {
    const seen = new Set<string>();
    return raw.filter((m) => !seen.has(m.id) && !!seen.add(m.id));
  }, [raw]);

  // ── Stay at the newest message unless the reader scrolled up ──
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [waiting, setWaiting] = useState(false);
  const toEnd = useCallback(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
    atEnd.current = true;
    setWaiting(false);
  }, []);
  const newest = messages[messages.length - 1];
  useEffect(() => {
    if (!newest) return;
    if (atEnd.current || newest.username === me) toEnd();
    else setWaiting(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest?.id]);
  useEffect(() => {
    if (!box.current) return;
    // The keyboard, the gift view, and pictures that arrive after their line.
    const ro = new ResizeObserver(() => { if (atEnd.current) toEnd(); });
    ro.observe(box.current);
    if (list.current) ro.observe(list.current);
    return () => ro.disconnect();
  }, [toEnd]);

  // ── Plus members hold their own message to pin it for 60 s ──
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(t);
  }, [notice]);
  const pin = useCallback(async (msg: ChatMessage) => {
    haptic('medium');
    const token = localStorage.getItem('token');
    if (!token) return;
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/streams/${streamId}/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messageId: msg.id }),
      });
      if (res.ok) return; // the chat:pinned broadcast draws it
      const data = await res.json().catch(() => null);
      setNotice((data?.code || data?.error?.code) === 'PIN_QUOTA' ? "You've used today's pin" : "That message couldn't be pinned");
    } catch {
      setNotice("That message couldn't be pinned");
    }
  }, [streamId]);

  return (
    <div className={`relative min-h-0 ${className}`}>
      <div
        ref={box}
        role="log"
        aria-live="polite"
        aria-label="Chat"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (atEnd.current) setWaiting(false);
        }}
        className="scrollbar-hide flex h-full flex-col overflow-y-auto overscroll-contain pt-6"
        style={{ WebkitMaskImage: 'linear-gradient(transparent, #000 24px)', maskImage: 'linear-gradient(transparent, #000 24px)' }}
      >
        <div ref={list} className="mt-auto flex-none">
        {messages.map((m) => (
          <Line
            key={m.id}
            msg={m}
            host={!!m.username && m.username === hostUsername}
            haloed={(haloRings?.[m.username] ?? 0) > Date.now()}
            onHold={plus && !!me && m.username === me && m.type === 'text' ? pin : undefined}
          />
        ))}
        </div>
      </div>
      {waiting && (
        <button type="button" onClick={toEnd} className="q-btn q-btn-sm q-btn-quiet absolute bottom-2 left-1/2 -translate-x-1/2">
          New messages
        </button>
      )}
      {notice && <p role="status" className="absolute inset-x-0 bottom-0 bg-ground py-1 text-label text-secondary">{notice}</p>}
    </div>
  );
}

function Line({ msg, host, haloed, onHold }: { msg: ChatMessage; host: boolean; haloed: boolean; onHold?: (m: ChatMessage) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => { if (timer.current) clearTimeout(timer.current); };
  useEffect(() => clear, []);

  if (msg.type === 'system') {
    return <p className="flex-none py-[5px] pl-10 text-body text-tertiary">{msg.content}</p>;
  }
  const isGift = msg.type === 'gift' && !!msg.giftType;
  const quantity = msg.quantity ?? 1;
  return (
    <div
      className="flex flex-none items-start gap-3 py-[5px] text-chat"
      title={onHold ? 'Hold to pin for 60 seconds' : undefined}
      onPointerDown={onHold && (() => { clear(); timer.current = setTimeout(() => onHold(msg), HOLD_MS); })}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onContextMenu={onHold && ((e) => e.preventDefault())}
    >
      <Face name={msg.displayName} src={msg.avatarUrl} hueKey={msg.username} size={28} className={`-mt-[3px] ${haloed ? 'ring-2 ring-gold-400' : ''}`} />
      <p className="min-w-0 flex-1 break-words text-secondary">
        {msg.plus && <PlusBadge size="sm" className="mr-1" />}
        <span className={`font-[650] ${host ? 'text-[color:var(--hue-tint,var(--text-primary))]' : 'text-primary'}`}>{msg.displayName}</span>
        {host && <span className="ml-1.5 text-label text-tertiary">Host</span>}{' '}
        {isGift ? (
          <>
            sent {giftWords(msg.giftType!, quantity)}
            <GiftArt id={msg.giftType!} size={28} className="-my-1.5 ml-2 align-middle" />
            {msg.scoreMultiplier === 2 && <span className="ml-1.5 text-label text-tertiary">counts double</span>}
            {msg.content && <span className="block">{msg.content}</span>}
          </>
        ) : (
          msg.content
        )}
      </p>
    </div>
  );
}
