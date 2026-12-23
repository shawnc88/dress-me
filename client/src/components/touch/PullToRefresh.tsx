import { useCallback, useRef, useState, type ReactNode } from 'react';
import { PULL_PX, RUBBER } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { springDone, stepSpring } from '@/lib/touch/physics';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';

export interface PullToRefreshProps {
  onRefresh: () => Promise<unknown>;
  disabled?: boolean;
  /** True when the list is at the very top. Defaults to the page, which this app scrolls on <body>. */
  atTop?: () => boolean;
  className?: string;
  children: ReactNode;
}
/** Lists only. Not for Home, live rooms or message threads. */
export default function PullToRefresh({ onRefresh, disabled, atTop = () => Math.max(window.scrollY, document.body.scrollTop) <= 0, className = '', children }: PullToRefreshProps) {
  const reduced = useReducedMotionSafe();
  const list = useRef<HTMLDivElement>(null);
  const y = useRef(0), busy = useRef(false), stop = useRef(() => {});
  const top = useRef(atTop); top.current = () => !disabled && atTop();
  const [text, setText] = useState('');
  const put = (n: number) => { y.current = n; if (list.current) list.current.style.transform = n ? `translate3d(0,${n}px,0)` : ''; };
  const go = (to: number) => {
    stop.current();
    if (reduced) { put(to); return; }
    let s = { x: y.current, v: 0 };
    stop.current = run((dt) => { s = stepSpring(s, to, dt); const d = springDone(s, to); put(d ? to : s.x); return !d; });
  };
  const refresh = async () => {
    if (busy.current) return;
    busy.current = true; setText('Refreshing'); go(44);
    try { await onRefresh(); setText('Updated'); } catch { setText("Couldn't refresh. Check your connection."); }
    setTimeout(() => { busy.current = false; go(0); setText(''); }, 900);
  };
  const drag = useTouchDrag({
    disabled,
    overLinks: true, // these lists are made of links
    canStart: (e) => e.pointerType === 'touch' && !busy.current && top.current(),
    accept: (dx, dy) => dy > Math.abs(dx) * 1.2,
    onStart: () => stop.current(),
    onMove: (i) => {
      const n = Math.max(0, i.dy), eased = n <= PULL_PX ? n * 0.8 : PULL_PX * 0.8 + (n - PULL_PX) * RUBBER;
      put(eased); setText(eased >= PULL_PX ? 'Let go to refresh' : 'Pull to refresh');
    },
    onEnd: () => { if (y.current >= PULL_PX) void refresh(); else { go(0); setText(''); } },
    onCancel: () => { if (y.current && !busy.current) { go(0); setText(''); } },
  });
  const set = useCallback((n: HTMLDivElement | null) => {
    drag.ref(n);
    if (!n) return;
    let x0 = 0, y0 = 0, ok = false;
    n.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; ok = top.current(); }, { passive: true, capture: true });
    n.addEventListener('touchmove', (e) => {
      if (ok && e.cancelable && e.touches[0].clientY - y0 > Math.abs(e.touches[0].clientX - x0)) e.preventDefault();
    }, { passive: false });
  }, [drag.ref]);
  return (
    <div ref={set} className={`relative overflow-hidden ${className}`}>
      <p role="status" className="absolute inset-x-0 top-0 grid h-11 place-items-center text-[14px] text-white/75">{text}</p>
      <div ref={list} className="relative">{children}</div>
    </div>
  );
}
