import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { BANDS, lookOf, say, sentence } from '@/lib/spectacle/looks';

export interface BannerProps {
  type: string; count: number; giver: string; host: string; names?: string[];
  big: boolean; width: number;
  /** Where the colour opens from, px. */
  x: number;
  /** Hug the picture's round corners from below, sit on its bottom edge, or stand alone. */
  shape: 'under' | 'on' | 'free';
  still: boolean;
  onClose?: () => void;
}
// This cut of the display face is about a third of an em a letter; other scripts come from the phone's own, wider, font.
const wide = (t: string, em: number) => Array.from(t).reduce((n, c) => { const p = c.codePointAt(0)!; return n + (p > 0x2e7f ? 1 : p > 0x24f ? 0.62 : em); }, 0);
const cutOne = (t: string) => `${Array.from(t.replace(/…$/, '')).slice(0, -1).join('').trimEnd()}…`;

/** One line: who gave what to whom. A long name is cut, the gift never is. */
export function GiftBanner({ type, count, giver, host, names, big, width, x, shape, still, onClose }: BannerProps) {
  const l = lookOf(type), em = big ? 0.4 : 0.46, least = type === 'diamond' ? 24 : big ? 24 : 19, most = big ? 44 : 22, room = width - 34;
  const { parts, size } = useMemo(() => {
    const p = say(type, count, giver, host);
    while (wide(sentence(p), em) * least > room && p.giver.length > 4) p.giver = cutOne(p.giver);
    while (wide(sentence(p), em) * least > room && p.host.length > 4) p.host = cutOne(p.host);
    return { parts: p, size: Math.max(least, Math.min(most, room / wide(sentence(p), em))) };
  }, [type, count, giver, host, em, least, most, room]);
  const full = sentence(say(type, count, giver, host)), extra = names && names.length > 1 ? (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ')) : '';
  const h = big ? 68 : shape === 'under' ? 64 : 48, up = shape === 'under' ? 28 : 0;
  const clip = shape === 'under' ? `path('M0 0A28 28 0 0 0 28 28H${width - 28}A28 28 0 0 0 ${width} 0V${h + up}H0Z')` : undefined;
  const bright = l.banner.ink === '#FFFFFF';
  return (
    <motion.div className="relative" style={{ height: h + up, marginTop: -up, clipPath: clip, borderRadius: shape === 'on' ? '0 0 28px 28px' : shape === 'free' ? 18 : undefined, overflow: 'hidden' }}
      initial={{ opacity: still ? 0 : 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: still ? 0.12 : 0.24 } }}>
      <motion.button type="button" onClick={onClose} disabled={!onClose} tabIndex={onClose ? 0 : -1} aria-label={onClose ? `${full}. Tap to close.` : full}
        className={`absolute inset-0 block w-full overflow-hidden px-[17px] text-left ${onClose ? 'pointer-events-auto' : ''}`}
        style={{ background: `linear-gradient(90deg, ${l.banner.from}, ${l.banner.to})`, color: l.banner.ink, paddingTop: up, textAlign: shape === 'free' ? 'center' : 'left' }}
        initial={still ? false : { clipPath: `circle(0px at ${x}px ${up}px)` }} animate={{ clipPath: `circle(${width + 80}px at ${x}px ${up}px)` }} transition={{ duration: still ? 0 : 0.34, ease: [0.2, 0.8, 0.2, 1] }}>
        {type === 'diamond' && <span aria-hidden className={still ? '' : 'show-bands'} style={{ position: 'absolute', left: 0, right: 0, top: up, height: 3, backgroundImage: `linear-gradient(90deg, ${[...BANDS, BANDS[0]].join(',')})`, backgroundSize: '50% 100%' }} />}
        {!still && <span aria-hidden className={`show-sweep ${type === 'spotlight' ? 'show-late' : ''}`} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: 130, background: `linear-gradient(100deg, transparent, rgba(255,255,255,${bright ? 0.34 : 0.75}), transparent)` }} />}
        <span aria-hidden className={`relative flex h-full flex-col justify-center ${type === 'spotlight' && !still ? 'show-lit' : ''}`}>
          <span className={`${big ? 't-moment' : 't-h2'} block whitespace-nowrap`} style={{ fontSize: size, lineHeight: 1.02, ...(big ? { letterSpacing: '.012em', wordSpacing: '.04em' } : {}) }}>{sentence(parts)}</span>
          {extra && <span className="block truncate text-[14px] font-semibold leading-[18px]">{extra}</span>}
        </span>
      </motion.button>
      <style jsx global>{`
        @keyframes show-sweep { from { transform: translateX(-140px); } to { transform: translateX(480px); } }
        @keyframes show-lit { 0%, 62% { opacity: .76; } 71%, 100% { opacity: 1; } }
        @keyframes show-bands { to { background-position: -100% 0; } }
        .show-sweep { animation: show-sweep 900ms cubic-bezier(.4,0,.3,1) 420ms both; }
        .show-sweep.show-late { animation-delay: 2650ms; }
        .show-lit { animation: show-lit 4200ms linear both; }
        .show-bands { animation: show-bands 2600ms linear infinite; }
      `}</style>
    </motion.div>
  );
}
