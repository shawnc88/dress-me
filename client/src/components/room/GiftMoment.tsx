import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, useReducedMotion } from 'framer-motion';
import { GiftFlood, type FloodGift } from '@/components/room/GiftFlood';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { thumbUrl } from '@/components/live-effects/glb/manifest';
import { GIFTS } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import { haptic } from '@/utils/native';
import { connectSocket, getSocket } from '@/utils/socket';

/** Total value that earns the moment. Ten Stars count the same as one Crown. */
export const BIG_GIFT = 300;

/** Height of the pinned row at the foot of the room: composer, or Send. The moment never covers it. */
export const ROOM_FOOT = 'calc(60px + max(12px, env(safe-area-inset-bottom, 0px)))';
export const ROOM_FOOT_KEYBOARD = '68px';

const HOLD = 2500;
const MAX_HOLD = 6000; // a run of repeats may keep it up this long, no longer

interface Moment extends FloodGift {
  key: number;
  username: string;
}

let nextKey = 0;

interface GiftMomentProps {
  streamId: string;
  /** Where the giver stands, px from the left of the room: the color spreads from there. */
  originFor?: (username: string) => number;
  /** Small room for words: the keyboard is up. */
  compact?: boolean;
  /** Told while a gift is showing, so nothing else sits where it lands. */
  onActive?: (active: boolean) => void;
}

/**
 * A gift worth 300 or more: the strip under the picture fills with color for
 * 2.5 s and says who sent it. Never covers the picture's face or the pinned row.
 *
 * Put it inside <Stage top={...}>: it needs that slot's position and the
 * Stage's height variables. One per screen. One gift at a time, in order;
 * the same gift from the same person adds up instead of queueing.
 */
export function GiftMoment({ streamId, originFor, compact = false, onActive }: GiftMomentProps) {
  const v = useVisibleHeight();
  const still = useReducedMotion();
  const [now, setNow] = useState<Moment | null>(null);
  const current = useRef<Moment | null>(null);
  const queue = useRef<Moment[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const started = useRef(0);

  const show = useCallback((m: Moment | null) => {
    if (timer.current) clearTimeout(timer.current);
    const same = !!m && m.key === current.current?.key;
    current.current = m;
    setNow(m);
    if (!m) return;
    if (!same) { started.current = Date.now(); haptic('medium'); }
    const left = Math.min(HOLD, Math.max(0, MAX_HOLD - (Date.now() - started.current)));
    timer.current = setTimeout(() => show(queue.current.shift() ?? null), left);
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!streamId || !token) return;
    const socket = getSocket() ?? connectSocket(token);
    const onGift = (d: any) => {
      if (!d || (d.streamId && d.streamId !== streamId) || !(Number(d.threads) >= BIG_GIFT)) return;
      const count = Math.max(1, Number(d.quantity) || 1);
      const giver = d.pool ? d.pool.clubName || 'The club' : firstName(d.sender || 'Someone');
      const username = d.senderUsername || giver;
      const same = (m: Moment | null | undefined) => !!m && m.username === username && m.giftType === d.giftType && m.giver === giver;

      const cur = current.current;
      if (same(cur)) { show({ ...cur!, count: cur!.count + count }); return; }
      const waiting = queue.current.find(same);
      if (waiting) { waiting.count += count; return; }
      const m = { key: ++nextKey, username, giver, giftType: d.giftType, count };
      if (cur) queue.current.push(m);
      else show(m);
    };
    socket.on('gift-received', onGift);
    return () => {
      socket.off('gift-received', onGift);
      if (timer.current) clearTimeout(timer.current);
      queue.current = [];
      current.current = null;
      setNow(null);
    };
  }, [streamId, show]);

  // The art has to be there the instant a gift lands, so fetch it once the room has settled.
  useEffect(() => {
    const t = setTimeout(() => GIFTS.forEach((g) => { const src = thumbUrl(g.id); if (src) new Image().src = src; }), 1500);
    return () => clearTimeout(t);
  }, []);

  const active = !!now;
  useEffect(() => { onActive?.(active); }, [active, onActive]);

  return (
    <div
      className="pointer-events-none absolute -inset-x-4"
      style={{
        // This slot starts 7px under the notch; the strip starts where the picture ends.
        top: 'calc(var(--stage-h) - env(safe-area-inset-top, 0px) - 7px)',
        height: `calc(${v.height ? `${v.height}px` : '100dvh'} - var(--stage-h) - ${compact ? ROOM_FOOT_KEYBOARD : ROOM_FOOT})`,
      }}
    >
      <AnimatePresence>
        {now && <GiftFlood key={now.key} m={now} x={originFor?.(now.username) ?? 42} still={!!still} compact={compact} onSkip={() => show(queue.current.shift() ?? null)} />}
      </AnimatePresence>
    </div>
  );
}
