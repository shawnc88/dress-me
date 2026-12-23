import { useCallback, useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import GiftTurntable, { type TurntableHandle } from '@/components/touch/GiftTurntable';
import { GiftHalo, ThrowCue, setCues } from '@/components/touch/ThrowCue';
import { portalRoot } from '@/components/touch/portalRoot';
import { LINE_FROM_BOTTOM } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { lifts } from '@/lib/touch/lift';
import { springDone, stepSpring } from '@/lib/touch/physics';
import { RESTING, canLiftFrom, reduce, type ThrowEvent, type ThrowState } from '@/lib/touch/sendMachine';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { useTouchDrag, type DragInfo } from '@/lib/touch/useTouchDrag';
import { haptic } from '@/utils/native';

interface PracticeThrowProps { id: string; name: string; stageRef: RefObject<HTMLElement>; onThrown: () => void; size?: number }

/**
 * The room's throw, for practice: the same line, the same timing, the same
 * moves. It only calls `onThrown`. Nothing here can send, spend or be seen by
 * anyone; tests/unit/practice-wall.test.ts keeps it that way.
 */
export default function PracticeThrow({ id, name, stageRef, onThrown, size = 116 }: PracticeThrowProps) {
  const reduced = useReducedMotionSafe();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const st = useRef<ThrowState>(RESTING);
  const table = useRef<TurntableHandle>(null), spot = useRef<HTMLDivElement>(null), fly = useRef<HTMLDivElement>(null);
  const [flying, setFlying] = useState(false);
  const g = useRef({ mode: '' as '' | 'turn' | 'lift', y: 0, ox: 0, oy: 0, line: 0, left: 0, top: 0, stage: { left: 0, width: 0 }, stop: () => {} });

  const dispatch = useCallback((e: ThrowEvent) => {
    const before = st.current, r = reduce(before, e);
    st.current = r.state;
    if (r.state.phase !== before.phase || r.state.arm !== before.arm) { if (r.state.phase === 'armed') haptic('medium'); rerender(); }
    return r.send;
  }, []);
  const place = (lag = { x: 0, y: 0 }) => { if (fly.current) fly.current.style.transform = `translate3d(${g.current.ox - lag.x}px,${g.current.oy - lag.y}px,0)`; };
  const home = (vx = 0, vy = 0) => {
    let x = { x: g.current.ox, v: vx }, y = { x: g.current.oy, v: vy };
    g.current.stop();
    g.current.stop = run((dt) => {
      x = stepSpring(x, 0, dt); y = stepSpring(y, 0, dt);
      g.current.ox = x.x; g.current.oy = y.x; place();
      if (!springDone(x, 0) || !springDone(y, 0)) return true;
      setFlying(false);
      return false;
    });
  };
  const lineNow = () => { const s = stageRef.current?.getBoundingClientRect(); return s ? s.bottom - LINE_FROM_BOTTOM : null; };
  /** From turning to carrying, in the same touch. */
  const lift = (i: DragInfo) => {
    const s = stageRef.current?.getBoundingClientRect(), b = spot.current?.getBoundingClientRect(), line = lineNow(), y0 = i.y - i.dy;
    if (!s || !b || line === null || !canLiftFrom(y0, line)) { table.current?.turn(i.dx, i.dy); return; }
    g.current.stop();
    Object.assign(g.current, { mode: 'lift', ox: i.dx, oy: i.dy, y: i.y, line, left: b.left, top: b.top, stage: { left: s.left, width: s.width } });
    table.current?.rest();
    setFlying(true);
    setCues(3);
    dispatch({ type: 'lift', quote: { giftId: id, label: name, quantity: 1, total: 1 }, y: y0, lineY: line });
    haptic('light');
    const lag = { x: i.dx, y: i.dy }; // it was still on the table: catch up with the finger, don't jump to it
    g.current.stop = run((dt, now) => {
      if (g.current.mode !== 'lift') return false;
      dispatch({ type: 'frame', y: g.current.y, lineY: g.current.line, t: now });
      lag.x *= Math.exp(-dt / 60); lag.y *= Math.exp(-dt / 60);
      place(lag);
      return true;
    });
  };
  const drag = useTouchDrag({
    onPress: () => { dispatch({ type: 'rest' }); table.current?.grab(); },
    accept: () => true,
    onStart: () => { g.current.mode = 'turn'; },
    onMove: (i) => {
      if (g.current.mode === 'turn') { if (!reduced && lifts(i.dx, i.dy)) lift(i); else table.current?.turn(i.dx, i.dy); return; }
      if (g.current.mode === 'lift') { Object.assign(g.current, { ox: i.dx, oy: i.dy, y: i.y }); dispatch({ type: 'move', y: i.y, lineY: g.current.line }); }
    },
    onEnd: (i) => {
      const { mode, line } = g.current;
      g.current.mode = '';
      if (mode === 'turn') { table.current?.letGo(i.vx, i.vy); return; }
      if (mode !== 'lift') return;
      if (dispatch({ type: 'release', vy: i.vy, y: i.y, lineY: line })) { g.current.stop(); setFlying(false); onThrown(); } else home(i.vx, i.vy);
    },
    onCancel: () => {
      const { mode } = g.current;
      g.current.mode = '';
      if (mode === 'lift') { dispatch({ type: 'cancel' }); home(); } else table.current?.letGo(0);
    },
  });
  const stopThrow = drag.cancel;
  useEffect(() => { stopThrow(); dispatch({ type: 'rest' }); }, [id, name, stopThrow, dispatch]);
  useEffect(() => { const c = g.current; return () => { c.mode = ''; c.stop(); }; }, []);

  const { phase, arm } = st.current;
  const held = phase === 'lifted' || phase === 'armed';
  // Letting go counts only once the gold line has really been on the glass.
  useEffect(() => {
    if (phase !== 'armed') return;
    let r = requestAnimationFrame(() => { r = requestAnimationFrame(() => dispatch({ type: 'painted', arm })); });
    return () => cancelAnimationFrame(r);
  }, [phase, arm, dispatch]);
  useEffect(() => {
    if (phase !== 'missed') return;
    const t = setTimeout(() => dispatch({ type: 'rest' }), 4000);
    return () => clearTimeout(t);
  }, [phase, dispatch]);

  return (
    <div className="flex items-center justify-center gap-5">
      <div ref={spot} className="relative flex-none" style={{ width: size, height: size }}>
        <GiftHalo id={id} />
        <ThrowCue key={id} id={id} size={size} on={!reduced && !flying} stageRef={stageRef} spotRef={spot} />
        <div ref={drag.ref} className="relative" style={{ touchAction: 'none', opacity: flying ? 0 : 1, WebkitTouchCallout: 'none' }}>
          <GiftTurntable key={id} ref={table} giftId={id} label={name} size={size} interactive={false} sway />
        </div>
      </div>
      <p className="t-h2 min-w-0">{name}</p>
      <p className="sr-only" aria-live="polite">{phase === 'armed' ? `Let go to practice ${name}` : phase === 'missed' ? 'Nothing played. Hold past the line until it turns gold.' : ''}</p>
      {(held || flying) && createPortal(
        <div aria-hidden className="pointer-events-none">
          {held && <div data-testid="practice-line" className="fixed z-[89] h-[3px]" style={{ left: g.current.stage.left, width: g.current.stage.width, top: g.current.line - 2, background: phase === 'armed' ? '#F5C044' : '#fff' }} />}
          {held && <p className="fixed z-[89] rounded-lg bg-[#07060E] px-2.5 py-1.5 text-body font-semibold text-[#F7F5FA]" style={{ left: g.current.stage.left + 12, top: g.current.line + 8 }}>{phase === 'armed' && <span className="block text-gold-400">Let go to practice</span>}{name}</p>}
          {flying && (
            <div ref={fly} className="fixed z-[90]" style={{ left: g.current.left, top: g.current.top, width: size, height: size, willChange: 'transform', transform: `translate3d(${g.current.ox}px,${g.current.oy}px,0)` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/gifts/thumbs/${id}.png`} alt="" draggable={false} className="h-full w-full object-contain" />
            </div>
          )}
        </div>, portalRoot())}
    </div>
  );
}
