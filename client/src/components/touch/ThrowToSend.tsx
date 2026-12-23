import { useCallback, useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { LIFT_CONE, LINE_FROM_BOTTOM } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { stepSpring, springDone } from '@/lib/touch/physics';
import { RESTING, canLiftFrom, reduce, sameQuote, throwAllowed, type Quote, type ThrowEvent, type ThrowState } from '@/lib/touch/sendMachine';
import { useSendGuard, type OnSend } from '@/lib/touch/useSendGuard';
import { useTouchDrag, type DragInfo } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { lookOf } from '@/lib/spectacle/looks';
import { haptic } from '@/utils/native';
import GiftTurntable, { type TurntableHandle } from './GiftTurntable';
import { portalRoot } from './portalRoot';

export interface ThrowToSendProps {
  gift: { id: string; label: string; unitCost: number; quantity: number };
  /** Word for the currency, for example "coins". */
  currency: string;
  balance: number;
  /** Stream or creator id. The send lock and unconfirmed sends are kept per recipient, outside this component. */
  recipientId: string;
  /** The picture. The line is drawn over it. The gift must sit below it, or it can only be turned. */
  stageRef: RefObject<HTMLElement>;
  /** False when signed out, Plus is needed, the keyboard is open or the stream ended. Turning still works. */
  enabled?: boolean;
  size?: number;
  /** Must always settle. Resolve 'failed' only when the server clearly refused. Pass `attemptId` to the server. */
  onSend: OnSend;
  onNeedMore?: () => void;
  /**
   * One row and no button, for a panel that already has its own Send and its own words for the result.
   * That Send must run through the same guard: `guardFor(recipientId)`.
   */
  bare?: boolean;
  /** No room for words beside it: they are only read out. */
  wordless?: boolean;
  /** Called after an unknown result so the balance can be fetched again. */
  onRefreshBalance?: () => void;
}
/** How often the wordless cue has shown. 3 = never again. */
const CUE = 'bwm_throw_cue';
const cues = () => { try { return localStorage.getItem('bwm_throw_hint') ? 3 : Number(localStorage.getItem(CUE)) || 0; } catch { return 3; } };
const setCues = (n: number) => { try { localStorage.setItem(CUE, String(n)); } catch { /* private mode */ } };
/** Every direction turns the gift; this far up, and nearly straight, it comes off the table instead. */
export const LIFT_PX = 48;
export const lifts = (dx: number, dy: number) => -dy > LIFT_PX && (Math.atan2(Math.abs(dx), -dy) * 180) / Math.PI <= LIFT_CONE;
const quoteOf = ({ gift: g }: ThrowToSendProps): Quote => ({ giftId: g.id, label: g.label, quantity: g.quantity, total: g.unitCost * g.quantity });
const nameOf = (q: Quote) => (q.quantity > 1 ? `${q.quantity} ${q.label}s` : q.label);

/** Light in the gift's own colours, behind it. */
export function GiftHalo({ id }: { id: string }) {
  const g = lookOf(id).glow;
  return <span aria-hidden className="pointer-events-none absolute inset-[-28%] rounded-full" style={{ opacity: 0.4, background: `radial-gradient(circle closest-side, ${g.map(([c, at, a]) => `${c}${Math.round(a * 255).toString(16).padStart(2, '0')} ${at * 100}%`).join(',')})` }} />;
}

/** No words: soon after a gift is picked, its ghost floats up onto the picture once. Three times ever, or until a throw. */
function ThrowCue({ id, size, on, stageRef, spotRef }: { id: string; size: number; on: boolean; stageRef: RefObject<HTMLElement>; spotRef: RefObject<HTMLElement> }) {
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

export default function ThrowToSend(p: ThrowToSendProps) {
  const { gift, currency, balance, stageRef, enabled = true, size = 132 } = p;
  const quote = quoteOf(p);
  const reduced = useReducedMotionSafe();
  const { guard, view } = useSendGuard(p.recipientId);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const st = useRef<ThrowState>(RESTING);
  const table = useRef<TurntableHandle>(null);
  const spot = useRef<HTMLDivElement>(null);
  const fly = useRef<HTMLDivElement>(null);
  // Where the picture was when the gift was lifted. The line is drawn from this and judged by this.
  const geo = useRef({ lineY: 0, left: 0, top: 0, stage: { left: 0, top: 0, width: 0, height: 0 } });
  const g = useRef({ mode: '' as '' | 'turn' | 'lift', y: 0, ox: 0, oy: 0, stop: () => {} });
  const [flying, setFlying] = useState(false);
  const canThrow = enabled && !reduced && throwAllowed(quote, balance);
  const latest = useRef({ p, canThrow }); latest.current = { p, canThrow };


  const dispatch = useCallback((e: ThrowEvent) => {
    const before = st.current;
    const r = reduce(before, e);
    st.current = r.state;
    if (r.state.phase !== before.phase || r.state.arm !== before.arm) {
      if (r.state.phase === 'armed') haptic('medium');
      rerender();
    }
    return r.send;
  }, []);

  const send = (q: Quote) => guard.run(q, latest.current.p.onSend, (result) => {
    if (result === 'sent') haptic('success');
    if (result === 'unknown') latest.current.p.onRefreshBalance?.();
  });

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

  const cancel = () => {
    const { mode } = g.current;
    g.current.mode = '';
    if (mode === 'turn') table.current?.letGo(0);
    if (mode === 'lift') { dispatch({ type: 'cancel' }); glide(0, 0, 0, 0, false); }
  };
  /** The picture moved or changed size, so the line on screen is no longer where it was promised. */
  const stageMoved = () => {
    const s = stageRef.current?.getBoundingClientRect(), o = geo.current.stage;
    return !s || Math.abs(s.top - o.top) > 1 || Math.abs(s.left - o.left) > 1 || Math.abs(s.width - o.width) > 1 || Math.abs(s.height - o.height) > 1;
  };
  const lineOf = (s: DOMRect) => s.bottom - LINE_FROM_BOTTOM;

  /** From turning to carrying, in the same touch. Where the finger first came down decides if it may be thrown. */
  const lift = (i: DragInfo) => {
    const s = stageRef.current?.getBoundingClientRect(), b = spot.current?.getBoundingClientRect(), y0 = i.y - i.dy;
    if (guard.get().locked || !s || !b || !canLiftFrom(y0, lineOf(s))) { table.current?.turn(i.dx, i.dy); return; }
    geo.current = { lineY: lineOf(s), left: b.left, top: b.top, stage: { left: s.left, top: s.top, width: s.width, height: s.height } };
    g.current.stop();
    Object.assign(g.current, { mode: 'lift', ox: i.dx, oy: i.dy, y: i.y });
    table.current?.rest();
    setFlying(true);
    setCues(3);
    dispatch({ type: 'lift', quote, y: y0, lineY: geo.current.lineY });
    haptic('light');
    const lag = { x: i.dx, y: i.dy }; // it was still on the table: catch up with the finger, don't jump to it
    g.current.stop = run((dt, now) => {
      if (g.current.mode !== 'lift') return false;
      if (stageMoved()) { stopThrow(); return false; }
      dispatch({ type: 'frame', y: g.current.y, lineY: geo.current.lineY, t: now });
      lag.x *= Math.exp(-dt / 60); lag.y *= Math.exp(-dt / 60);
      place(g.current.ox - lag.x, g.current.oy - lag.y);
      return true;
    });
  };

  const drag = useTouchDrag({
    onPress: () => { guard.clearResult(); dispatch({ type: 'rest' }); table.current?.grab(); },
    accept: () => true,
    onStart: () => { g.current.mode = 'turn'; },
    onMove: (i) => {
      if (g.current.mode === 'turn') {
        if (canThrow && lifts(i.dx, i.dy)) lift(i);
        else table.current?.turn(i.dx, i.dy);
        return;
      }
      if (g.current.mode === 'lift') {
        Object.assign(g.current, { ox: i.dx, oy: i.dy, y: i.y });
        dispatch({ type: 'move', y: i.y, lineY: geo.current.lineY });
      }
    },
    onEnd: (i) => {
      if (g.current.mode === 'turn') { g.current.mode = ''; table.current?.letGo(i.vx, i.vy); return; }
      if (g.current.mode !== 'lift') return;
      const now = latest.current, frozen = st.current.quote;
      // Last look at everything the offer depended on. A frame may not have run since it changed.
      if (!frozen || stageMoved() || !now.canThrow || !sameQuote(frozen, quoteOf(now.p))) { cancel(); return; }
      g.current.mode = '';
      if (dispatch({ type: 'release', vy: i.vy, y: i.y, lineY: geo.current.lineY }) && send(frozen)) {
        const { stage: s, left, top } = geo.current;
        glide(s.left + s.width - 64 - left - size / 2, s.top + s.height - 124 - top - size / 2, i.vx, i.vy, true); // where it will arrive
      } else glide(0, 0, i.vx, i.vy, false);
    },
    onCancel: () => { if (g.current.mode) cancel(); else table.current?.letGo(0); },
  });

  // Anything that changes what would be bought, or whether it can be, ends the throw.
  const stopThrow = drag.cancel;
  useEffect(() => { stopThrow(); guard.clearResult(); dispatch({ type: 'rest' }); }, [gift.id, gift.quantity, quote.total, enabled, guard, stopThrow, dispatch]);
  useEffect(() => { if (!canThrow) stopThrow(); }, [canThrow, stopThrow]);
  useEffect(() => { const c = g.current; return () => { c.mode = ''; c.stop(); }; }, []);

  const { phase, arm } = st.current;
  const held = phase === 'lifted' || phase === 'armed';
  // Letting go counts only after the armed state has really been on the glass: committed, then two frames.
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

  const name = nameOf(quote);
  const cost = `${quote.total.toLocaleString()} ${currency}`;
  const short = quote.total > balance;
  const { pending, slow, locked, result, warning } = view;
  const off = locked || held || !enabled;
  const doubt = !held && !result && (!pending || slow) ? warning : null;
  const status =
    phase === 'lifted' ? `${name}, ${cost}. Drag past the line to send.` :
    phase === 'armed' ? `${name}, ${cost}. Let go to send, or drag back to cancel.` :
    doubt ? `${nameOf(doubt)} not confirmed. Check your balance before trying again.` :
    pending ? 'Sending' : result?.kind === 'sent' ? 'Sent' :
    result?.kind === 'failed' ? "Didn't send. You weren't charged." :
    phase === 'missed' ? 'Not sent. Hold past the line until it turns gold.' : '';
  const { lineY, stage } = geo.current;
  const fromLeft = geo.current.left + size / 2 < stage.left + stage.width / 3;
  const steps = phase === 'lifted' || phase === 'armed' || phase === 'missed' ? status : '';

  return (
    <div className={p.bare ? 'relative flex w-full items-center justify-center' : 'flex flex-col items-center gap-2'}>
      <div ref={spot} className="relative" style={{ width: size, height: size }}>
        <GiftHalo id={gift.id} />
        <ThrowCue key={gift.id} id={gift.id} size={size} on={canThrow && !flying} stageRef={stageRef} spotRef={spot} />
        <div ref={drag.ref} style={{ touchAction: 'none', opacity: flying ? 0 : 1, transition: flying ? 'opacity 140ms linear' : undefined, WebkitTouchCallout: 'none' }}>
          <GiftTurntable ref={table} giftId={gift.id} label={gift.label} size={size} interactive={false} sway />
        </div>
      </div>
      {p.bare ? (
        <div className="absolute inset-y-0 right-0 flex items-center" style={{ left: `calc(50% + ${size / 2 + 12}px)` }}>
          <p aria-hidden className="text-label text-secondary">{phase === 'missed' && !p.wordless ? steps : ''}</p>
          <p className="sr-only" aria-live="polite">{steps}</p>
        </div>
      ) : (<>
      {/* Always this tall, so no message can move the button that spends coins. */}
      <div className="flex w-full items-center justify-center gap-2" style={{ height: 44 }}>
        <p aria-hidden className="text-center text-[14px] leading-5 text-white/75">
          {status !== 'Sending' && status !== 'Sent' && status}
        </p>
        {doubt && <button type="button" onClick={() => guard.dismiss()} aria-label="OK, hide this message" className="h-11 shrink-0 rounded-full px-3 text-[14px] font-semibold text-white">OK</button>}
      </div>
      <p className="sr-only" aria-live="polite">{status}</p>
      {/* aria-disabled, not disabled: a disabled button would drop keyboard focus in the middle of a send. */}
      <button
        type="button"
        aria-disabled={off}
        onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}
        onClick={() => {
          if (!enabled || held || guard.get().locked) return;
          if (short) p.onNeedMore?.(); else send(quote);
        }}
        className="min-h-[52px] w-full rounded-full bg-gold-400 px-5 text-[17px] font-bold text-[#07060E]"
        style={{ opacity: off ? 0.5 : 1 }}
      >
        {pending ? (slow ? 'Still checking' : 'Sending') : locked && result?.kind === 'sent' ? 'Sent' : short ? `Get more ${currency}` : `Send ${name}, ${cost}`}
      </button>
      </>)}
      {(held || flying) && createPortal(
        <div className="pointer-events-none" aria-hidden>
          {held && <div data-testid="send-line" className="fixed" style={{ left: stage.left, width: stage.width, top: lineY - 2, height: 2, zIndex: 89, background: phase === 'armed' ? '#F5C044' : '#fff' }} />}
          {flying && (
            <div ref={fly} className="fixed" style={{ left: geo.current.left, top: geo.current.top, width: size, height: size, zIndex: 90, willChange: 'transform', transform: `translate3d(${g.current.ox}px,${g.current.oy}px,0)` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/gifts/thumbs/${gift.id}.png`} alt="" width={size} height={size} draggable={false} className="h-full w-full object-contain" />
            </div>
          )}
          {/* On the side the gift did not come from, and under it, so the words never hide what is in the hand.
              On the right it stays clear of the sound button. */}
          {held && (
            <p className="fixed rounded-lg bg-[#07060E] px-2.5 py-1.5 text-[13px] font-semibold leading-4 text-white" style={{ ...(fromLeft ? { right: window.innerWidth - stage.left - stage.width + 72 } : { left: stage.left + 8 }), top: lineY + 8, maxWidth: Math.max(88, stage.width / 2 - size / 2 - 16), zIndex: 89 }}>
              {phase === 'armed' && <span className="block text-gold-400">Let go to send</span>}
              {name}<br />{cost}
            </p>
          )}
        </div>, portalRoot())}
    </div>
  );
}
