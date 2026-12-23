import { useCallback, useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import GiftTurntable, { type TurntableHandle } from '@/components/touch/GiftTurntable';
import { portalRoot } from '@/components/touch/portalRoot';
import { LIFT_CONE, LINE_FROM_BOTTOM } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { springDone, stepSpring } from '@/lib/touch/physics';
import { RESTING, canLiftFrom, reduce, type ThrowEvent, type ThrowState } from '@/lib/touch/sendMachine';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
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
  const place = () => { if (fly.current) fly.current.style.transform = `translate3d(${g.current.ox}px,${g.current.oy}px,0)`; };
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
  const drag = useTouchDrag({
    onPress: () => { dispatch({ type: 'rest' }); table.current?.grab(); },
    accept: (dx, dy) => Math.abs(dx) >= Math.abs(dy) || (dy < 0 && !reduced),
    holdScroll: (dx, dy) => !reduced && dy < 0 && -dy > Math.abs(dx),
    onStart: (i) => {
      const s = stageRef.current?.getBoundingClientRect(), b = spot.current?.getBoundingClientRect(), line = lineNow();
      const up = (Math.atan2(Math.abs(i.dx), -i.dy) * 180) / Math.PI <= LIFT_CONE;
      if (reduced || !s || !b || line === null || !up || !canLiftFrom(i.y - i.dy, line)) { g.current.mode = 'turn'; return; }
      g.current.stop();
      Object.assign(g.current, { mode: 'lift', ox: i.dx, oy: i.dy, y: i.y, line, left: b.left, top: b.top, stage: { left: s.left, width: s.width } });
      table.current?.rest();
      setFlying(true);
      dispatch({ type: 'lift', quote: { giftId: id, label: name, quantity: 1, total: 1 }, y: i.y - i.dy, lineY: line });
      haptic('light');
      g.current.stop = run((_dt, now) => {
        if (g.current.mode !== 'lift') return false;
        dispatch({ type: 'frame', y: g.current.y, lineY: g.current.line, t: now });
        place();
        return true;
      });
    },
    onMove: (i) => {
      if (g.current.mode === 'turn') table.current?.turn(i.dx, i.dy);
      if (g.current.mode === 'lift') { Object.assign(g.current, { ox: i.dx, oy: i.dy, y: i.y }); dispatch({ type: 'move', y: i.y, lineY: g.current.line }); }
    },
    onEnd: (i) => {
      const { mode, line } = g.current;
      g.current.mode = '';
      if (mode === 'turn') { table.current?.letGo(i.vx); return; }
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

  const words = phase === 'lifted' ? 'Drag it past the line.' : phase === 'armed' ? `Let go to practice ${name}`
    : phase === 'missed' ? 'Hold past the line until it turns gold.' : reduced ? 'Turn it with your finger, or tap See it.' : 'Turn it, or drag it up onto your stage.';
  return (
    <div className="flex items-center gap-3">
      <div ref={spot} className="flex-none" style={{ width: size, height: size }}>
        <div ref={drag.ref} style={{ touchAction: 'pan-y', opacity: flying ? 0 : 1, WebkitTouchCallout: 'none' }}>
          <GiftTurntable ref={table} giftId={id} label={name} size={size} interactive={false} />
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="t-h2">{name}</p>
        <p className="mt-1 text-body" aria-live="polite">{words}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {([['Turn left', -45], ['Turn right', 45]] as const).map(([label, by]) => (
            <button key={label} type="button" onClick={() => { table.current?.grab(); table.current?.turn(by / 0.6, 0); table.current?.letGo(0); }} className="q-btn q-btn-quiet !px-3.5">{label}</button>
          ))}
        </div>
      </div>
      {(held || flying) && createPortal(
        <div aria-hidden className="pointer-events-none">
          {held && <div data-testid="practice-line" className="fixed z-[89] h-[3px]" style={{ left: g.current.stage.left, width: g.current.stage.width, top: g.current.line - 2, background: phase === 'armed' ? '#F5C044' : '#fff' }} />}
          {held && <p className="fixed z-[89] rounded-lg bg-[#07060E] px-2.5 py-1.5 text-body font-semibold" style={{ left: g.current.stage.left + 12, top: g.current.line - 44, color: phase === 'armed' ? '#F5C044' : '#F7F5FA' }}>{words}</p>}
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
