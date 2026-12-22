import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { DISMISS_PX, FLICK_V } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { springDone, stepSpring } from '@/lib/touch/physics';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';

export interface DragToDismissProps { onDismiss: () => void; axis?: 'y' | 'x'; backdropRef?: RefObject<HTMLElement>; /** Give it a size, and the content fills it. */ className?: string; children: ReactNode }
/** Extra to the close button and Escape, which the viewer keeps. */
export default function DragToDismiss({ onDismiss, axis = 'y', backdropRef, className, children }: DragToDismissProps) {
  const reduced = useReducedMotionSafe();
  const inner = useRef<HTMLDivElement>(null);
  const p = useRef(0), stop = useRef(() => {});
  const put = (n: number) => {
    p.current = n;
    const far = Math.min(1, Math.abs(n) / 400);
    if (inner.current) inner.current.style.transform = n ? `${axis === 'y' ? `translate3d(0,${n}px,0)` : `translate3d(${n}px,0,0)`} scale(${1 - far * 0.12})` : '';
    if (backdropRef?.current) backdropRef.current.style.opacity = String(1 - far);
  };
  const go = (to: number, v: number, then?: () => void) => {
    stop.current();
    if (reduced) { put(to); then?.(); return; }
    let s = { x: p.current, v };
    stop.current = run((dt) => { s = stepSpring(s, to, dt); const d = to ? Math.abs(s.x) >= Math.abs(to) - 10 : springDone(s, to); put(d ? to : s.x); if (d) then?.(); return !d; });
  };
  useEffect(() => () => stop.current(), []);
  const drag = useTouchDrag({
    canStart: () => (window.visualViewport?.scale ?? 1) < 1.01, // zoomed in: the finger looks around
    accept: (dx, dy) => (axis === 'y' ? Math.abs(dy) > Math.abs(dx) : Math.abs(dx) > Math.abs(dy)),
    onStart: () => stop.current(),
    onMove: (i) => put(axis === 'y' ? i.dy : i.dx),
    onEnd: (i) => {
      const d = axis === 'y' ? i.dy : i.dx, v = axis === 'y' ? i.vy : i.vx;
      const flick = Math.abs(v) > FLICK_V && v * d > 0, back = Math.abs(v) > FLICK_V && v * d < 0;
      if (!back && (Math.abs(d) > DISMISS_PX || flick)) go(Math.sign(d) * (axis === 'y' ? window.innerHeight : window.innerWidth), v, onDismiss); else go(0, v);
    },
    onCancel: () => { if (p.current) go(0, 0); },
  });
  return <div ref={drag.ref} className={className ?? 'relative'} style={{ touchAction: axis === 'y' ? 'pan-x pinch-zoom' : 'pan-y pinch-zoom' }}><div ref={inner} className={className && 'h-full'}>{children}</div></div>;
}
