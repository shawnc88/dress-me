import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { GiftArt } from '@/components/gift/GiftArt';
import { giftHue } from '@/lib/hue';
import { giftWords } from '@/lib/liveEffects/catalog';

/** The color behind a big gift. Set to false for a plain dark panel with the same words and timing. */
export const GIFT_FLOOD = true;

const EASE = [0.2, 0.8, 0.2, 1] as const;
const GOLD = new Set(['crown', 'halo']);

export interface FloodGift {
  /** "Nia", "The club", or "You". */
  giver: string;
  giftType: string;
  count: number;
}

/** Crown and Halo are gold with dark words. Every other gift stands on its own color with white ones. */
function lookOf(giftType: string) {
  if (!GIFT_FLOOD) return { fill: 'bg-ink-800', words: 'rgb(var(--fg))' };
  return GOLD.has(giftType) ? { fill: 'bg-[#F5C044]', words: 'var(--on-gold)' } : { fill: 'bg-hue-field', words: 'rgb(var(--fg))' };
}

/**
 * One big gift, drawn: color spreading from `x`, who sent it, and the gift
 * itself. Fills its parent. Only props: it never listens, sends or plays a
 * sound, so the room and practice can share it.
 */
export function GiftFlood({ m, x, still, compact, onSkip }: { m: FloodGift; x: number; still: boolean; compact: boolean; onSkip: () => void }) {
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

  const look = lookOf(m.giftType);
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
        data-hue={giftHue(m.giftType)}
        className={`absolute inset-0 ${look.fill}`}
        initial={still ? { opacity: 0 } : { clipPath: `circle(0px at ${origin}px 0px)` }}
        animate={still ? { opacity: 1 } : { clipPath: `circle(620px at ${origin}px 0px)` }}
        transition={still ? fade : { duration: 0.32, ease: EASE }}
      />
      <motion.span
        aria-hidden
        className={`absolute inset-0 flex flex-col justify-center overflow-hidden px-4 ${compact ? '' : 'pt-3'}`}
        style={{ color: look.words }}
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
