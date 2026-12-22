import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { DOCK_MARGIN } from '@/lib/touch/constants';
import { pickCorner, rubber, springDone, stepSpring, type Corner, type CornerMap } from '@/lib/touch/physics';
import { run } from '@/lib/touch/frameLoop';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { haptic } from '@/utils/native';

const WORDS: Record<Corner, string> = { tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' };
const ALL: Corner[] = ['tl', 'tr', 'br', 'bl'];
export interface DockablePieceProps {
  id: string;
  label: string;
  size: { w: number; h: number };
  /** Positioned box it lives in. The piece must be rendered inside it. */
  bounds: RefObject<HTMLElement>;
  /** Space to keep clear: headers, controls, safe areas. */
  insets?: { top?: number; right?: number; bottom?: number; left?: number };
  corners?: Corner[];
  /** Extra shift for one corner, for something that sits only there, like a name. */
  nudge?: CornerMap;
  /** Not movable for now: it takes this place in `bounds` instead, still the same element. */
  fill?: CSSProperties;
  defaultCorner?: Corner;
  persist?: boolean;
  onTap?: () => void;
  onClose?: () => void;
  children: ReactNode;
}

/** Children stay in the same element for life, so a playing video never remounts. */
export default function DockablePiece({ id, label, size, bounds, insets, corners = ALL, nudge, fill, defaultCorner = 'tr', persist = true, onTap, onClose, children }: DockablePieceProps) {
  const reduced = useReducedMotionSafe();
  const el = useRef<HTMLDivElement | null>(null);
  const pos = useRef({ x: 0, y: 0 });
  const from = useRef({ x: 0, y: 0 });
  const at = useRef<CornerMap>({});
  const corner = useRef<Corner>(corners.includes(defaultCorner) ? defaultCorner : corners[0]);
  const stop = useRef(() => {});
  const [said, setSaid] = useState('');
  const { top = 0, right = 0, bottom = 0, left = 0 } = insets ?? {};
  const list = corners.join();
  const shift = useRef(nudge); shift.current = nudge;
  const free = !fill;
  // While it fills a place, nothing may move it: not a finger still down, nor the cancel that follows.
  const canMove = useRef(free); canMove.current = free;
  const [tries, retry] = useState(0);

  const put = () => { if (el.current && canMove.current) el.current.style.transform = `translate3d(${pos.current.x}px,${pos.current.y}px,0)`; };
  const measure = useCallback(() => {
    const b = bounds.current;
    if (!b) return;
    const x0 = left + DOCK_MARGIN, y0 = top + DOCK_MARGIN;
    const x1 = Math.max(x0, b.clientWidth - right - DOCK_MARGIN - size.w), y1 = Math.max(y0, b.clientHeight - bottom - DOCK_MARGIN - size.h);
    const every: Record<Corner, { x: number; y: number }> = { tl: { x: x0, y: y0 }, tr: { x: x1, y: y0 }, bl: { x: x0, y: y1 }, br: { x: x1, y: y1 } };
    at.current = Object.fromEntries((list.split(',') as Corner[]).map((c) => [c, { x: every[c].x + (shift.current?.[c]?.x ?? 0), y: every[c].y + (shift.current?.[c]?.y ?? 0) }]));
  }, [bounds, left, right, top, bottom, size.w, size.h, list]);

  const park = useCallback((c: Corner, vx = 0, vy = 0, instant = false) => {
    const t = at.current[c];
    if (!t || !canMove.current) return;
    corner.current = c;
    stop.current();
    if (instant) { pos.current = { ...t }; put(); return; }
    let sx = { x: pos.current.x, v: vx }, sy = { x: pos.current.y, v: vy };
    stop.current = run((dt) => {
      sx = stepSpring(sx, t.x, dt); sy = stepSpring(sy, t.y, dt);
      const done = springDone(sx, t.x) && springDone(sy, t.y);
      pos.current = done ? { ...t } : { x: sx.x, y: sy.x };
      put();
      if (done && el.current) el.current.style.willChange = '';
      return !done;
    });
  }, []);
  const remember = (c: Corner) => { if (persist) try { localStorage.setItem(`bwm_dock_${id}`, c); } catch { /* private mode */ } };

  useLayoutEffect(() => {
    if (!free) { stop.current(); if (el.current) { el.current.style.transform = ''; el.current.style.willChange = ''; } return; }
    if (!bounds.current) { retry((n) => n + 1); return; } // first pass: the box around us gets its ref after we do
    if (persist) try {
      const c = localStorage.getItem(`bwm_dock_${id}`) as Corner | null;
      if (c && list.split(',').includes(c)) corner.current = c;
    } catch { /* private mode */ }
    measure();
    park(corner.current, 0, 0, true);
    const b = bounds.current;
    const ro = new ResizeObserver(() => { measure(); park(corner.current, 0, 0, true); });
    ro.observe(b);
    return () => { ro.disconnect(); stop.current(); };
  }, [id, persist, list, bounds, measure, park, free, tries]);

  const step = (c: Corner) => {
    measure(); park(c, 0, 0, reduced); remember(c);
    if (reduced) el.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], 120);
    setSaid(`${label}, ${WORDS[c]}`);
  };
  const next = () => step(corners[(corners.indexOf(corner.current) + 1) % corners.length]);
  const drag = useTouchDrag({
    disabled: !free,
    onPress: () => { stop.current(); if (el.current) el.current.style.willChange = 'transform'; },
    onStart: () => { measure(); from.current = { ...pos.current }; },
    onMove: (i) => {
      const c = Object.values(at.current);
      const xs = c.map((p) => p!.x), ys = c.map((p) => p!.y);
      pos.current = {
        x: rubber(from.current.x + i.dx, Math.min(...xs), Math.max(...xs)),
        y: rubber(from.current.y + i.dy, Math.min(...ys), Math.max(...ys)),
      };
      put();
    },
    onEnd: (i) => {
      const c = pickCorner(pos.current, i, at.current);
      if (c !== corner.current) haptic('light');
      park(c, i.vx, i.vy, reduced); remember(c);
    },
    onCancel: () => park(corner.current, 0, 0, reduced),
    onTap,
  });
  const setEl = useCallback((n: HTMLDivElement | null) => { el.current = n; drag.ref(n); }, [drag.ref]);

  return (
    <div
      ref={setEl} role="group" aria-label={label} tabIndex={free ? 0 : undefined}
      onKeyDown={(e) => {
        if (!free || e.target !== e.currentTarget) return;
        const c = corner.current;
        if ((e.key === 'Enter' || e.key === ' ') && onTap) { e.preventDefault(); onTap(); return; }
        const want = e.key === 'ArrowLeft' ? `${c[0]}l` : e.key === 'ArrowRight' ? `${c[0]}r` : e.key === 'ArrowUp' ? `t${c[1]}` : e.key === 'ArrowDown' ? `b${c[1]}` : '';
        if (!want) return;
        e.preventDefault();
        if (corners.includes(want as Corner)) step(want as Corner);
      }}
      className={`group absolute select-none outline-none ${free ? 'left-0 top-0 z-30 rounded-2xl focus-visible:ring-2 focus-visible:ring-gold-400' : ''}`}
      style={fill ?? { width: size.w, height: size.h, touchAction: 'none', cursor: 'grab' }}
    >
      <div className={`h-full w-full overflow-hidden ${free ? 'rounded-2xl bg-[#14111F]' : ''}`}>{children}</div>
      {free && <button type="button" onClick={next}
        className="sr-only focus:not-sr-only focus:absolute focus:bottom-1 focus:left-1 focus:rounded-full focus:bg-[#07060E] focus:px-3 focus:py-2 focus:text-[13px] focus:text-white">
        Move
      </button>}
      {onClose && (
        <button type="button" aria-label={`Close ${label}`} onClick={onClose} className="absolute right-0 top-0 grid h-11 w-11 place-items-center text-white">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-[#07060E] text-[16px] leading-none" aria-hidden>&times;</span>
        </button>
      )}
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
}
