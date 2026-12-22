import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { GiftArt } from '@/components/gift/GiftArt';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';
import { thumbUrl } from '@/components/live-effects/glb/manifest';
import { GIFTS, giftWords } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import { haptic } from '@/utils/native';
import { connectSocket, getSocket } from '@/utils/socket';

/** The gold flood. Set to false for a plain dark panel with the same words and timing. */
export const GIFT_FLOOD = true;
/** Total value that earns the moment. Ten Stars count the same as one Crown. */
export const BIG_GIFT = 300;

/** Height of the pinned row at the foot of the room: composer, or Send. The moment never covers it. */
export const ROOM_FOOT = 'calc(60px + max(12px, env(safe-area-inset-bottom, 0px)))';
export const ROOM_FOOT_KEYBOARD = '68px';

const HOLD = 2500;
const MAX_HOLD = 6000; // a run of repeats may keep it up this long, no longer
const EASE = [0.2, 0.8, 0.2, 1] as const;

interface Moment {
  key: number;
  username: string;
  giver: string;
  giftType: string;
  count: number;
}


let nextKey = 0;

interface GiftMomentProps {
  streamId: string;
  /** Where the giver stands, px from the left of the room: the gold spreads from there. */
  originFor?: (username: string) => number;
  /** Small room for words: the keyboard is up. */
  compact?: boolean;
  /** Told while a gift is showing, so nothing else sits where it lands. */
  onActive?: (active: boolean) => void;
}

/**
 * A gift worth 300 or more: the strip under the picture turns gold for 2.5 s
 * and says who sent it. Never covers the picture's face or the pinned row.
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
        {now && <Flood key={now.key} m={now} x={originFor?.(now.username) ?? 42} still={!!still} compact={compact} onSkip={() => show(queue.current.shift() ?? null)} />}
      </AnimatePresence>
    </div>
  );
}

function Flood({ m, x, still, compact, onSkip }: { m: Moment; x: number; still: boolean; compact: boolean; onSkip: () => void }) {
  const [origin] = useState(x); // people may come and go while it plays
  const box = useRef<HTMLButtonElement>(null);
  const [width, setWidth] = useState(390);
  useEffect(() => { if (box.current) setWidth(box.current.clientWidth); }, []);

  const what = giftWords(m.giftType, m.count);
  const art = compact ? 88 : 172;
  // Both lines share one size. This cut of the display face is about a third of an
  // em a letter; a name it has no letters for comes from the phone's own, wider, font.
  const wide = (t: string) => Array.from(t).reduce((n, c) => n + (c.codePointAt(0)! > 0x24f ? (c.codePointAt(0)! > 0x2e7f ? 1 : 0.62) : compact ? 0.37 : 0.335), 0);
  const room = [width - 32 - art + (compact ? 0 : 8), width - 32];
  const least = compact ? 22 : 30;
  // A long name is cut short; "sent" and the gift never are.
  const tail = compact ? ` sent ${what}` : ' sent';
  let giver = m.giver;
  while (giver.length > 4 && wide(giver + tail) * least > room[0]) giver = `${Array.from(giver.replace(/…$/, '')).slice(0, -1).join('').trimEnd()}…`;
  const lines = compact ? [giver + tail] : [giver + tail, what];
  const size = Math.max(least, Math.min(compact ? 44 : 72, ...lines.map((l, i) => room[i] / wide(l))));

  const fade = { duration: 0.12 };
  return (
    <motion.button
      ref={box}
      type="button"
      onClick={onSkip}
      aria-label={`${m.giver} sent ${what}. Tap to close.`}
      className="pointer-events-auto absolute inset-0 block w-full text-left"
      exit={{ opacity: 0, transition: { duration: still ? 0.12 : 0.24 } }}
    >
      <motion.span
        aria-hidden
        className={`absolute inset-0 ${GIFT_FLOOD ? 'bg-[#F5C044]' : 'bg-ink-800'}`}
        initial={still ? { opacity: 0 } : { clipPath: `circle(0px at ${origin}px 0px)` }}
        animate={still ? { opacity: 1 } : { clipPath: `circle(620px at ${origin}px 0px)` }}
        transition={still ? fade : { duration: 0.32, ease: EASE }}
      />
      <motion.span
        aria-hidden
        className={`absolute inset-0 flex flex-col justify-center overflow-hidden px-4 ${compact ? '' : 'pt-3'}`}
        style={{ color: GIFT_FLOOD ? 'var(--on-gold)' : 'rgb(var(--fg))' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={still ? fade : { duration: 0.16, delay: 0.12 }}
      >
        {lines.map((l, i) => (
          <span key={i} className="t-moment truncate" style={{ fontSize: size, lineHeight: 0.98 }}>{l}</span>
        ))}
      </motion.span>
      {/* Lands across the picture's bottom edge, on the right: clear of the face. */}
      <motion.span
        aria-hidden
        className="absolute right-2 block"
        style={{ top: compact ? -40 : -112 }}
        initial={still ? { opacity: 0 } : { opacity: 0, y: -24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={still ? fade : { duration: 0.42, ease: EASE, opacity: { duration: 0.16 } }}
      >
        <GiftArt id={m.giftType} size={art} />
      </motion.span>
    </motion.button>
  );
}
