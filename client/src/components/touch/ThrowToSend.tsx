import { useCallback, useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { LIFT_CONE, LINE_FROM_BOTTOM } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { stepSpring, springDone } from '@/lib/touch/physics';
import { RESTING, reduce, throwAllowed, type Quote, type SendResult, type ThrowEvent, type ThrowState } from '@/lib/touch/sendMachine';
import { useSendGuard, type OnSend } from '@/lib/touch/useSendGuard';
import { useTouchDrag, type DragInfo } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { haptic } from '@/utils/native';
import GiftTurntable, { type TurntableHandle } from './GiftTurntable';

export interface ThrowToSendProps {
  gift: { id: string; label: string; unitCost: number; quantity: number };
  /** Word for the currency, for example "coins". */
  currency: string;
  balance: number;
  recipient: string;
  /** The picture. Must be position: relative. The line is drawn inside it. */
  stageRef: RefObject<HTMLElement>;
  /** False when signed out, Plus is needed, the keyboard is open or the stream ended. Turning still works. */
  enabled?: boolean;
  size?: number;
  /** Must always settle. Resolve 'failed' only when the server clearly refused. */
  onSend: OnSend;
  onNeedMore?: () => void;
  /** Called after an unknown result so the balance can be fetched again. */
  onRefreshBalance?: () => void;
}
const HINT = 'bwm_throw_hint';

export default function ThrowToSend(p: ThrowToSendProps) {
  const { gift, currency, balance, stageRef, enabled = true, size = 132 } = p;
  const total = gift.unitCost * gift.quantity;
  const quote: Quote = { giftId: gift.id, label: gift.label, quantity: gift.quantity, total };
  const reduced = useReducedMotionSafe();
  const { guard, busy } = useSendGuard();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const st = useRef<ThrowState>(RESTING);
  const table = useRef<TurntableHandle>(null);
  const spot = useRef<HTMLDivElement>(null);
  const fly = useRef<HTMLImageElement>(null);
  const geo = useRef({ lineY: 0, left: 0, top: 0, stageX: 0, stageY: 0 });
  const g = useRef({ mode: '' as '' | 'turn' | 'lift', x: 0, y: 0, ox: 0, oy: 0, up: false, stop: () => {} });
  const [flying, setFlying] = useState(false);
  const [hint, setHint] = useState(false);
  const canThrow = enabled && !reduced && throwAllowed(quote, balance);
  const latest = useRef(p); latest.current = p;

  useEffect(() => { try { setHint(!localStorage.getItem(HINT)); } catch { /* private mode */ } }, []);

  const dispatch = useCallback((e: ThrowEvent) => {
    const before = st.current;
    const r = reduce(before, e);
    st.current = r.state;
    if (r.state.phase !== before.phase) {
      if (r.state.phase === 'armed') haptic('medium');
      rerender();
    }
    return r.send;
  }, []);

  const onResult = useCallback((result: SendResult) => {
    dispatch({ type: 'settle', result });
    if (result === 'sent') haptic('success');
    if (result === 'unknown') latest.current.onRefreshBalance?.();
    if (result === 'sent') setTimeout(() => dispatch({ type: 'rest' }), 1000);
  }, [dispatch]);

  const place = (x: number, y: number, s = 1, o = 1) => {
    if (!fly.current) return;
    fly.current.style.transform = `translate3d(${x}px,${y}px,0) scale(${s})`;
    fly.current.style.opacity = String(o);
  };
  /** Spring the picture of the gift somewhere, then put it away. */
  const glide = (tx: number, ty: number, vx: number, vy: number, shrink: boolean) => {
    let sx = { x: g.current.ox, v: vx }, sy = { x: g.current.oy, v: vy };
    const y0 = sy.x;
    g.current.stop();
    g.current.stop = run((dt) => {
      sx = stepSpring(sx, tx, dt); sy = stepSpring(sy, ty, dt);
      g.current.ox = sx.x; g.current.oy = sy.x;
      const k = shrink ? Math.min(1, Math.abs(sy.x - y0) / Math.max(1, Math.abs(ty - y0))) : 0;
      place(sx.x, sy.x, 1 - 0.45 * k, 1 - k * 0.9);
      if (springDone(sx, tx) && springDone(sy, ty)) { setFlying(false); return false; }
      return true;
    });
  };
  const goHome = (vx = 0, vy = 0) => glide(0, 0, vx, vy, false);

  const cancel = () => {
    if (g.current.mode === 'turn') table.current?.letGo(0);
    if (g.current.mode === 'lift') { g.current.up = false; dispatch({ type: 'cancel' }); goHome(); }
    g.current.mode = '';
  };
  const point = (i: DragInfo) => ({ y: i.y, lineY: geo.current.lineY, t: i.t });

  const drag = useTouchDrag({
    onPress: () => { if (st.current.phase !== 'sending') dispatch({ type: 'rest' }); },
    onStart: (i) => {
      const angle = (Math.atan2(Math.abs(i.dx), -i.dy) * 180) / Math.PI;
      const stage = stageRef.current, el = spot.current;
      if (canThrow && !guard.locked && stage && el && angle <= LIFT_CONE) {
        const s = stage.getBoundingClientRect(), b = el.getBoundingClientRect();
        geo.current = { lineY: s.bottom - LINE_FROM_BOTTOM, left: b.left, top: b.top, stageX: s.left + s.width / 2, stageY: s.top + s.height * 0.62 };
        g.current.stop();
        g.current = { ...g.current, mode: 'lift', ox: i.dx, oy: i.dy, x: i.x, y: i.y, up: true };
        table.current?.reset();
        setFlying(true);
        setHint(false);
        try { localStorage.setItem(HINT, '1'); } catch { /* private mode */ }
        dispatch({ type: 'lift', quote });
        haptic('light');
        // A still finger sends no events, so the 120 ms is counted by the frame loop.
        g.current.stop = run((_dt, now) => {
          if (!g.current.up) return false;
          dispatch({ type: 'move', y: g.current.y, lineY: geo.current.lineY, t: now });
          place(g.current.ox, g.current.oy, 1);
          return true;
        });
      } else { g.current.mode = 'turn'; table.current?.grab(); }
    },
    onMove: (i) => {
      if (g.current.mode === 'turn') table.current?.turn(i.dx, i.dy);
      if (g.current.mode === 'lift') { Object.assign(g.current, { ox: i.dx, oy: i.dy, x: i.x, y: i.y }); dispatch({ type: 'move', ...point(i) }); }
    },
    onEnd: (i) => {
      if (g.current.mode === 'turn') { g.current.mode = ''; table.current?.letGo(i.vx); return; }
      if (g.current.mode !== 'lift') return;
      g.current.mode = ''; g.current.up = false;
      const frozen = st.current.quote;
      if (dispatch({ type: 'release', vy: i.vy, ...point(i) }) && frozen) {
        if (guard.run(frozen, latest.current.onSend, onResult)) {
          const o = geo.current;
          glide(o.stageX - o.left - size / 2, o.stageY - o.top - size / 2, i.vx, i.vy, true);
          return;
        }
      }
      goHome(i.vx, i.vy);
    },
    onCancel: cancel,
  });

  // Anything that changes what would be bought ends the throw.
  const stopThrow = drag.cancel;
  useEffect(() => { stopThrow(); dispatch({ type: 'rest' }); }, [gift.id, gift.quantity, total, enabled, stopThrow, dispatch]);
  useEffect(() => () => { g.current.stop(); g.current.up = false; }, []);

  const name = gift.quantity > 1 ? `${gift.quantity} ${gift.label}s` : gift.label;
  const cost = `${total.toLocaleString()} ${currency}`;
  const phase = st.current.phase;
  const held = phase === 'lifted' || phase === 'armed';
  const short = total > balance;
  const status =
    phase === 'lifted' ? `${name}, ${cost}. Drag past the line to send.` :
    phase === 'armed' ? `Let go to send ${name}, ${cost}. Drag back to cancel.` :
    phase === 'sending' ? 'Sending' : phase === 'sent' ? 'Sent' :
    phase === 'failed' ? "Didn't send. You weren't charged." :
    phase === 'unknown' ? "We couldn't confirm this one. Check your balance before trying again." : '';

  return (
    <div className="flex flex-col items-center gap-2">
      <div ref={spot} style={{ width: size, height: size }}>
        <div ref={drag.ref} style={{ touchAction: canThrow ? 'none' : 'pan-y', opacity: flying ? 0 : 1, WebkitTouchCallout: 'none' }}>
          <GiftTurntable ref={table} giftId={gift.id} label={gift.label} size={size} interactive={false} />
        </div>
      </div>
      <p className="min-h-[20px] text-center text-[14px] leading-5 text-white/75">
        {held ? '' : status || (hint && canThrow ? 'Drag up to send' : '')}
      </p>
      <p className="sr-only" aria-live="polite">{status}</p>
      <button
        type="button"
        disabled={busy || held || !enabled}
        onClick={() => {
          if (short) { p.onNeedMore?.(); return; }
          if (guard.locked) return;
          dispatch({ type: 'buttonSend', quote });
          guard.run(quote, p.onSend, onResult);
        }}
        className="min-h-[52px] w-full rounded-full bg-[#F5C044] px-5 text-[17px] font-bold text-[#07060E] disabled:opacity-50"
      >
        {busy ? 'Sending' : short ? `Get more ${currency}` : `Send ${name}, ${cost}`}
      </button>
      {held && stageRef.current && createPortal(
        <div className="pointer-events-none absolute inset-x-0" style={{ bottom: 0, height: LINE_FROM_BOTTOM, zIndex: 40 }} aria-hidden>
          <div className="h-[2px] w-full" style={{ background: phase === 'armed' ? '#F5C044' : '#fff' }} />
          <p className="mx-3 mt-2 w-fit rounded-lg bg-[#07060E] px-3 py-1.5 text-[15px] font-semibold leading-5 text-white">{status}</p>
        </div>, stageRef.current)}
      {flying && createPortal(
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={fly} src={`/gifts/thumbs/${gift.id}.png`} alt="" width={size} height={size} draggable={false}
          className="pointer-events-none fixed object-contain"
          style={{ left: geo.current.left, top: geo.current.top, width: size, height: size, zIndex: 90, willChange: 'transform',
            transform: `translate3d(${g.current.ox}px,${g.current.oy}px,0)` }} />, document.body)}
    </div>
  );
}
