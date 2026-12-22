import { useCallback, useRef, type CSSProperties, type RefObject } from 'react';
import { FLICK_V, RUBBER, SHEET_FRACTION, SHEET_MIN_FLICK } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { springDone, stepSpring } from '@/lib/touch/physics';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';

export interface SheetDragOptions {
  onClose: () => void;
  /** The scrolling body. It can pull the sheet only when scrolled to the top. */
  scrollRef?: RefObject<HTMLElement>;
  /** Dimmed layer behind; its opacity follows the finger. */
  backdropRef?: RefObject<HTMLElement>;
  /** Unsaved text or a payment running: the sheet resists and returns. A function is asked at the start of each drag. */
  locked?: boolean | (() => boolean);
  closeAt?: number; // px, instead of 30% of the height
}

/** Anything scrolled between the finger and the sheet takes the pull first. */
function scrolledInside(target: EventTarget | null, sheet: HTMLElement | null) {
  for (let n = target as HTMLElement | null; n && n !== sheet; n = n.parentElement) if (n.scrollTop > 0) return true;
  return false;
}

/** Spread sheetProps on the sheet and handleProps on the grabber or header. */
export function useSheetDrag({ onClose, scrollRef, backdropRef, locked, closeAt }: SheetDragOptions) {
  const reduced = useReducedMotionSafe();
  const el = useRef<HTMLElement | null>(null);
  const y = useRef(0), h = useRef(1), stop = useRef(() => {});
  const held = useRef(false), shut = useRef(false);
  const isLocked = () => (typeof locked === 'function' ? locked() : !!locked);
  const put = (n: number) => {
    y.current = n;
    if (el.current) el.current.style.transform = n ? `translate3d(0,${n}px,0)` : '';
    if (backdropRef?.current) backdropRef.current.style.opacity = String(1 - Math.min(1, Math.max(0, n) / h.current));
  };
  const go = (to: number, v: number, then?: () => void) => {
    stop.current();
    if (reduced) { put(to); then?.(); return; }
    let s = { x: y.current, v };
    stop.current = run((dt) => {
      s = stepSpring(s, to, dt);
      const done = to > 0 ? s.x >= to - 8 : springDone(s, to);
      put(done ? to : s.x);
      if (done) then?.();
      return !done;
    });
  };
  const drag = useTouchDrag({
    canStart: (e) => {
      const b = scrollRef?.current, t = e.target as Element;
      if (t.closest?.('[data-sheet-handle]') || !b || !b.contains(t)) return true;
      return e.pointerType !== 'mouse' && !scrolledInside(t, el.current); // a mouse selects text in the body
    },
    accept: (dx, dy) => dy > Math.abs(dx),
    onStart: () => { stop.current(); held.current = true; shut.current = isLocked(); h.current = el.current?.offsetHeight || 1; },
    onMove: (i) => put(i.dy < 0 || shut.current ? i.dy * RUBBER * (shut.current ? 0.5 : 0.4) : i.dy),
    onEnd: (i) => {
      held.current = false;
      const far = i.dy > (closeAt ?? h.current * SHEET_FRACTION), flick = i.vy > FLICK_V && i.dy >= SHEET_MIN_FLICK;
      if (!shut.current && !isLocked() && i.vy > -FLICK_V && (far || flick)) go(h.current, i.vy, onClose); else go(0, i.vy);
    },
    onCancel: () => { held.current = false; if (y.current) go(0, 0); },
  });
  const ref = useCallback((n: HTMLElement | null) => {
    el.current = n;
    drag.ref(n);
    if (!n) { stop.current(); return; }
    // Once the body is at the top and the finger pulls down, the page must not also scroll.
    let x0 = 0, y0 = 0, top = false;
    n.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; top = !(e.target as Element).closest?.('input[type="range"]') && !scrolledInside(e.target, n); }, { passive: true, capture: true });
    n.addEventListener('touchmove', (e) => {
      const dy = e.touches[0].clientY - y0;
      if (top && e.cancelable && dy > Math.abs(e.touches[0].clientX - x0)) e.preventDefault(); // a sideways row still scrolls
    }, { passive: false });
  }, [drag.ref, scrollRef]);
  return {
    /** Bring the sheet back up if a drag took it away and it is still wanted. */
    restore: () => { if (y.current && !held.current) go(0, 0); },
    sheetProps: { ref },
    handleProps: { 'data-sheet-handle': true, style: { touchAction: 'none' } as CSSProperties },
  };
}
