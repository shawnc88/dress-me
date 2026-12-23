import { useEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { lookOf } from '@/lib/spectacle/looks';
import { portalRoot } from './portalRoot';

/** How often the wordless cue has shown. 3 = never again. */
const CUE = 'bwm_throw_cue';
const cues = () => { try { return localStorage.getItem('bwm_throw_hint') ? 3 : Number(localStorage.getItem(CUE)) || 0; } catch { return 3; } };
export const setCues = (n: number) => { try { localStorage.setItem(CUE, String(n)); } catch { /* private mode */ } };

/** Light in the gift's own colours, behind it. */
export function GiftHalo({ id }: { id: string }) {
  const g = lookOf(id).glow;
  return <span aria-hidden className="pointer-events-none absolute inset-[-28%] rounded-full" style={{ opacity: 0.4, background: `radial-gradient(circle closest-side, ${g.map(([c, at, a]) => `${c}${Math.round(a * 255).toString(16).padStart(2, '0')} ${at * 100}%`).join(',')})` }} />;
}

/** No words: soon after a gift is picked, its ghost floats up onto the picture once. Three times ever, or until a throw. */
export function ThrowCue({ id, size, on, stageRef, spotRef }: { id: string; size: number; on: boolean; stageRef: RefObject<HTMLElement>; spotRef: RefObject<HTMLElement> }) {
  const el = useRef<HTMLImageElement>(null), ok = useRef(on);
  ok.current = on;
  useEffect(() => {
    const t = setTimeout(() => {
      const me = el.current, s = stageRef.current?.getBoundingClientRect(), b = spotRef.current?.getBoundingClientRect(), n = cues();
      if (!me?.animate || !s || !b || !ok.current || n >= 3) return;
      setCues(n + 1);
      // Over everything, like the thrown gift itself: inside the tray it would be cut off at the tray's top.
      const at = (x: number, y: number, k: number) => `translate3d(${x - size / 2}px,${y - size / 2}px,0) scale(${k})`;
      const x = b.left + size / 2, y = b.top + size / 2, up = s.bottom - Math.min(110, s.height * 0.3), to = s.right - 72;
      me.animate([
        { transform: at(x, y, 1), opacity: 0 }, { transform: at(x, y - 10, 1.04), opacity: 0.8, offset: 0.16 },
        { transform: at(x + (to - x) * 0.45, up - 6, 1.1), opacity: 0.8, offset: 0.62 }, { transform: at(to, up, 0.8), opacity: 0 },
      ], { duration: 1150, easing: 'cubic-bezier(.35,.1,.25,1)' });
    }, 700);
    return () => clearTimeout(t);
  }, [size, stageRef, spotRef]);
  // eslint-disable-next-line @next/next/no-img-element
  return createPortal(<img ref={el} data-testid="throw-cue" aria-hidden src={`/gifts/thumbs/${id}.png`} alt="" width={size} height={size} className="pointer-events-none fixed left-0 top-0 max-w-none object-contain" style={{ width: size, height: size, opacity: 0, zIndex: 88 }} />, portalRoot());
}
