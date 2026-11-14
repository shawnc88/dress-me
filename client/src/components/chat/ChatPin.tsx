import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { connectSocket, getSocket } from '@/utils/socket';
import PlusBadge from '@/components/plus/PlusBadge';

/**
 * ChatPin — one message held at the top of chat for 60 seconds.
 *
 * A Plus member can pin their own message once a day. The countdown is a real
 * timer on a real expiry, not urgency theatre: when it reaches zero the slot
 * collapses, and the creator can take it down sooner (`chat:unpinned`).
 *
 * Sockets (server contract): `chat:pinned` { pin: { id, messageId, userId,
 * expiresAt }, message } and `chat:unpinned` { pinId }.
 */

interface PinnedMessage {
  pinId: string;
  displayName: string;
  content: string;
  avatarUrl?: string | null;
  plus?: boolean;
  expiresAt: number;
}

function parseExpiry(value: unknown): number {
  const t = typeof value === 'string' ? Date.parse(value) : Number(value);
  return Number.isFinite(t) ? t : Date.now() + 60_000;
}

export function ChatPin({ streamId }: { streamId: string }) {
  const [pin, setPin] = useState<PinnedMessage | null>(null);
  const [left, setLeft] = useState(0);
  const pinRef = useRef<PinnedMessage | null>(null);
  pinRef.current = pin;

  useEffect(() => {
    if (!streamId) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;
    const socket = getSocket() ?? connectSocket(token);

    const onPinned = (data: any) => {
      const p = data?.pin;
      const m = data?.message;
      if (!p?.id) return;
      if (data.streamId && data.streamId !== streamId) return;
      setPin({
        pinId: p.id,
        displayName: m?.displayName || m?.username || 'Someone',
        content: m?.content || data?.content || '',
        avatarUrl: m?.avatarUrl ?? null,
        plus: m?.plus ?? true, // only Plus members can pin
        expiresAt: parseExpiry(p.expiresAt),
      });
    };
    const onUnpinned = (data: any) => {
      const id = data?.pinId ?? data?.id;
      setPin((cur) => (cur && (!id || cur.pinId === id) ? null : cur));
    };

    socket.on('chat:pinned', onPinned);
    socket.on('chat:unpinned', onUnpinned);
    return () => {
      socket.off('chat:pinned', onPinned);
      socket.off('chat:unpinned', onUnpinned);
    };
  }, [streamId]);

  useEffect(() => {
    if (!pin) { setLeft(0); return; }
    const tick = () => {
      const remaining = pin.expiresAt - Date.now();
      setLeft(Math.max(0, remaining));
      if (remaining <= 0) setPin(null);
    };
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [pin]);

  const seconds = Math.ceil(left / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <AnimatePresence>
      {pin && (
        <motion.div
          key={pin.pinId}
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, height: 0, marginBottom: 0 }}
          transition={{ duration: 0.2 }}
          aria-live="polite"
          className="mb-2 flex items-start gap-2 rounded-2xl bg-ink-950/70 px-3 py-2 backdrop-blur-xl"
          style={{ boxShadow: 'inset 3px 0 0 0 #F5C044, 0 0 18px rgba(245,192,68,0.14)' }}
        >
          <span className="mt-0.5 shrink-0">
            <PlusBadge size="sm" />
          </span>
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-primary">
            <span className="font-bold text-gold-300">{pin.displayName}</span>{' '}
            {pin.content}
          </p>
          <span className="shrink-0 text-[11px] font-semibold tabular-nums text-tertiary">
            Pinned · {clock}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default ChatPin;
