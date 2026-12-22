import { useEffect, useRef, useState } from 'react';
import { connectSocket, getSocket } from '@/utils/socket';
import PlusBadge from '@/components/plus/PlusBadge';

/**
 * ChatPin: one message held at the top of chat for 60 seconds.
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

  if (!pin) return null;
  return (
    <div role="status" className="flex items-start gap-2.5 rounded-[14px] bg-ink-900 px-3.5 py-2.5 text-body">
      {pin.plus && <PlusBadge size="sm" className="mt-[3px]" />}
      <p className="line-clamp-2 min-w-0 flex-1 break-words text-secondary">
        <span className="font-[650] text-primary">{pin.displayName}</span> {pin.content}
      </p>
      <span className="flex-none text-label tabular-nums text-tertiary" aria-hidden>{clock}</span>
    </div>
  );
}

export default ChatPin;
