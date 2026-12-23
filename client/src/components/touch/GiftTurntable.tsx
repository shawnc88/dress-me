import dynamic from 'next/dynamic';
import { RotateCcw, RotateCw } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CANVAS_IDLE, FLAT_TILT_MAX } from '@/lib/touch/constants';
import { run } from '@/lib/touch/frameLoop';
import { drag as turnTo, facing, goHome, grab as take, kick, letGo as release, mul, slerp, step, still, turnBy, type Quat } from '@/lib/touch/spin';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { MODELLESS, loadManifest, thumbUrl } from '@/components/live-effects/glb/manifest';
import { detectCapability } from '@/components/live-effects/glb/capability';
import { useStageStore, selectStageActive } from '@/components/live-effects/glb/stageStore';

const TouchCanvas = dynamic(() => import('./TouchCanvas'), { ssr: false });

/** Who may have the one 3D canvas in the app. A finger on a gift always wins. */
export const RANK = { small: 1, picked: 2, replay: 3, big: 4, finger: 5 };
interface Claim { rank: () => number; drop: () => void; want: () => void }
let owner: Claim | null = null;
const waiting = new Set<Claim>();
/** The highest rank gets it, the newest among equals. Whoever loses it goes back to its picture and may get it later. */
function claim(c: Claim) {
  if (owner === c) return true;
  if (owner && owner.rank() > c.rank()) { waiting.add(c); return false; }
  const old = owner;
  owner = c;
  waiting.delete(c);
  if (old) { old.drop(); waiting.add(old); }
  return true;
}
function free(c: Claim) {
  if (owner !== c) return;
  owner = null;
  const next = [...waiting].sort((a, b) => b.rank() - a.rank())[0];
  if (next) { waiting.delete(next); setTimeout(next.want, 0); }
}

const FADE = 120; // ms, picture to model and back
const SWAY_IDLE = 30_000; // ms without a finger before the model hands back to its picture
/** A flat picture has no back, so it only leans, the way the model would face. */
const leanOf = (q: Quat) => { const f = facing(q); return { yaw: FLAT_TILT_MAX * f.x, pitch: -FLAT_TILT_MAX * f.y }; };

export interface TurntableHandle {
  grab: () => void;
  turn: (dx: number, dy: number) => void;
  letGo: (vx: number, vy?: number) => void;
  /** A small push. */
  tap: (speed?: number) => void;
  /** Ease back to the picture's angle, for example while the gift is lifted. The model stays ready. */
  rest: () => void;
  /** Which way it faces, -1 left to 1 right. */
  facing: () => number;
}
export interface GiftTurntableProps {
  giftId: string;
  label: string;
  size?: number;
  /** False when a parent (ThrowToSend) owns the finger and drives the handle. */
  interactive?: boolean;
  /** Turns gently back and forth by itself until a finger takes over. Loads the model at once. */
  sway?: boolean;
  /** Stay a picture until someone touches it. */
  flat?: boolean;
  /** Do not swap picture for model yet: it is in flight. */
  hold?: boolean;
  /** 0 to 1: lit up for a celebration. */
  shine?: number;
  /** See RANK. */
  rank?: number;
  poster?: string;
  /** Visible turn buttons, for the inspector. */
  buttons?: boolean;
  onReady?: () => void;
}
const saveData = () => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

const Table = forwardRef<TurntableHandle, GiftTurntableProps>(function Table(
  { giftId, label, size = 160, interactive = true, sway = false, flat: stayFlat = false, hold = false, shine = 0, rank = RANK.picked, poster, buttons, onReady }, handle) {
  const reduced = useReducedMotionSafe();
  const moves = sway && !reduced;
  const stageBusy = useStageStore(selectStageActive);
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const spin = useRef(still());
  const view = useRef<Quat>([0, 0, 0, 1]); // what the model shows: the picture's lean, blending into the real angle
  const blend = useRef(0);
  const swap = useRef<'' | 'in' | 'out'>(''); // waiting for the sway to pass the middle, where picture and model agree
  const swapFor = useRef(0);
  const readyNow = useRef(false);
  const draw = useRef<(() => void) | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLElement | null>(null);
  const stop = useRef(() => {});
  const idle = useRef<ReturnType<typeof setTimeout>>();
  const wish = useRef(0); // a drop cancels a wake that is still waiting for the manifest
  const now = useRef({ moves, hold, rank, held: false }); Object.assign(now.current, { moves, hold, rank });
  const flat = MODELLESS.has(giftId) || broken, wheel = MODELLESS.has(giftId);
  /** Fireworks is round and has no back: it spins on its face like a pinwheel. Degrees so far, and the last angle seen. */
  const roll = useRef({ deg: 0, q: [0, 0, 0, 1] as Quat });

  const paint = useCallback(() => {
    const q = spin.current.q, l = leanOf(q);
    view.current = blend.current >= 1 ? q : slerp(turnBy([0, 0, 0, 1], l.pitch, l.yaw), q, blend.current);
    draw.current?.();
    const w = roll.current;
    if (wheel) { // side to side and up and down both turn it; left alone it finds its way upright again
      const d = mul(q, [-w.q[0], -w.q[1], -w.q[2], w.q[3]]), s = d[3] < 0 ? -1 : 1, m = spin.current.mode;
      w.deg += (2 * s * (d[0] + d[1]) * 180) / Math.PI;
      if (m === 'home' || m === 'sway' || m === 'still') w.deg -= (((w.deg % 360) + 540) % 360 - 180) * 0.05;
    }
    w.q = q;
    if (img.current) img.current.style.transform = `perspective(600px) rotateX(${-l.pitch}deg) rotateY(${l.yaw}deg)${wheel ? ` rotateZ(${w.deg}deg)` : ''}`;
  }, [wheel]);
  const show = useCallback((on: boolean) => { swap.current = ''; readyNow.current = on; setReady(on); if (!on) blend.current = 0; }, []);

  const me = useRef<Claim>();
  /** Now, without ceremony: nobody can see it, or something else needs the graphics memory. */
  const drop = useCallback(() => {
    clearTimeout(idle.current);
    wish.current++;
    setLive(false); show(false);
    paint();
    if (me.current) free(me.current);
  }, [paint, show]);
  const lost = useCallback(() => { setBroken(true); drop(); }, [drop]);

  /** The one loop: turn, blend, and swap picture and model when they look the same. */
  const loop = useCallback(() => {
    stop.current();
    stop.current = run((dt) => {
      const more = step(spin.current, dt, now.current.moves);
      if (readyNow.current && blend.current < 1) blend.current = Math.min(1, blend.current + dt / 180);
      if (swap.current && !(swap.current === 'in' && now.current.hold)) {
        swapFor.current += dt;
        if (now.current.held || Math.abs(facing(spin.current.q).x) < 0.04 || swapFor.current > 2600) {
          const on = swap.current === 'in';
          show(on);
          if (!on) idle.current = setTimeout(drop, FADE * 2 + 40);
        }
      }
      paint();
      return more || !!swap.current || (readyNow.current && blend.current < 1);
    });
  }, [paint, show, drop]);
  const ask = useCallback((dir: 'in' | 'out') => { swap.current = dir; swapFor.current = 0; loop(); }, [loop]);

  // Starts whenever the finger is gone, never while it holds the gift.
  const countIdle = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      if (!now.current.moves) { goHome(spin.current); if (reduced) spin.current = still(); }
      ask('out'); // the picture fades in over the same view, then the canvas goes
    }, now.current.moves ? SWAY_IDLE : CANVAS_IDLE);
  }, [ask, reduced]);

  const wake = useCallback(() => {
    clearTimeout(idle.current);
    if (live) { if (draw.current && !readyNow.current) ask('in'); return; }
    if (flat || saveData() || document.hidden || selectStageActive(useStageStore.getState()) || detectCapability() !== 'glb') return;
    const mine = ++wish.current;
    void loadManifest().then(() => {
      if (mine !== wish.current || !box.current?.isConnected || selectStageActive(useStageStore.getState())) return;
      if (me.current && claim(me.current)) setLive(true);
    });
  }, [flat, live, ask]);
  const wakeRef = useRef(wake); wakeRef.current = wake;
  if (!me.current) me.current = { rank: () => (now.current.held ? RANK.finger : now.current.rank), drop, want: () => { wakeRef.current(); } };
  me.current.drop = drop;

  useEffect(() => { if (stageBusy) drop(); }, [stageBusy, drop]);
  useEffect(() => { const c = me.current!; setBroken(false); return () => { drop(); waiting.delete(c); }; }, [giftId, drop]);
  useEffect(() => () => stop.current(), []);
  // Picked, or flying in: it moves from the first frame. Setting up 3D can cost a few frames, so never in mid-flight.
  useEffect(() => {
    if (!moves) return;
    loop();
    if (!stayFlat && !hold) { wakeRef.current(); countIdle(); }
  }, [moves, stayFlat, hold, giftId, loop, countIdle]);
  useEffect(() => {
    if (!box.current) return;
    let away = false;
    const go = (seen: boolean) => {
      if (!seen) { away = true; stop.current(); drop(); } else if (away) { away = false; if (now.current.moves) loop(); }
    };
    const io = new IntersectionObserver(([e]) => go(e.isIntersecting));
    io.observe(box.current);
    const hide = () => { if (document.hidden) drop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', hide); };
  }, [drop, loop]);

  const grab = useCallback(() => { now.current.held = true; take(spin.current); wake(); loop(); }, [wake, loop]);
  const turn = useCallback((dx: number, dy: number) => { turnTo(spin.current, dx, dy); paint(); }, [paint]);
  const letGo = useCallback((vx: number, vy = 0) => { now.current.held = false; countIdle(); release(spin.current, vx, vy, !reduced); loop(); }, [reduced, countIdle, loop]);
  const tap = useCallback((speed?: number) => { if (reduced) return; kick(spin.current, speed); loop(); }, [reduced, loop]);
  const rest = useCallback(() => { now.current.held = false; countIdle(); if (reduced) { spin.current = still(); paint(); } else { goHome(spin.current); loop(); } }, [reduced, countIdle, loop, paint]);
  useImperativeHandle(handle, () => ({ grab, turn, letGo, tap, rest, facing: () => facing(spin.current.q).x }), [grab, turn, letGo, tap, rest]);

  const nudge = (dx: number) => { wake(); countIdle(); const s = spin.current; s.q = turnBy(s.q, 0, dx); s.wx = s.wy = 0; if (now.current.moves) release(s, 0, 0); else s.mode = 'still'; paint(); loop(); };
  const finger = useTouchDrag({
    disabled: !interactive,
    accept: () => true, // every direction turns it
    onPress: grab,
    onMove: (i) => turn(i.dx, i.dy),
    onEnd: (i) => letGo(i.vx, i.vy),
    onCancel: () => letGo(0, 0),
    onTap: () => tap(),
  });
  const setBox = useCallback((el: HTMLDivElement | null) => { box.current = el; finger.ref(el); }, [finger.ref]);
  const told = useRef(onReady); told.current = onReady;
  const shown = useCallback(() => { ask('in'); told.current?.(); }, [ask]);
  const src = poster ?? thumbUrl(giftId) ?? `/gifts/thumbs/${giftId}.png`;

  return (
    <div className="inline-flex flex-col items-center gap-3">
      <div
        ref={setBox}
        role="img"
        aria-label={interactive ? `${label}, turnable. Left and right arrows turn it.` : label}
        tabIndex={interactive ? 0 : -1}
        onKeyDown={(e) => {
          if (!interactive) return;
          if (e.key === 'ArrowLeft') nudge(-15);
          else if (e.key === 'ArrowRight') nudge(15);
          else if (e.key === 'Home') rest();
          else return;
          e.preventDefault();
        }}
        className="relative select-none rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-gold-400"
        style={{ width: size, height: size, touchAction: interactive ? 'none' : undefined, WebkitTouchCallout: 'none', cursor: 'grab' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} src={src} alt="" draggable={false} width={size} height={size}
          className="absolute inset-0 h-full w-full object-contain"
          style={{ opacity: ready ? 0 : 1, transition: `opacity ${FADE}ms linear ${ready ? FADE : 0}ms`, filter: shine ? `brightness(${1 + 0.3 * shine}) saturate(${1 + 0.15 * shine})` : undefined }} />
        {live && (
          // One covers the other before that one goes, so the gift never turns see-through.
          <div className="absolute inset-0" style={{ opacity: ready ? 1 : 0, transition: `opacity ${FADE}ms linear ${ready ? 0 : FADE}ms` }}>
            <TouchCanvas giftId={giftId} pose={view} draw={draw} shine={shine} onLost={lost} onReady={shown} />
          </div>
        )}
      </div>
      {buttons && (
        <div className="flex gap-2">
          <button type="button" aria-label="Turn left" className="grid h-11 w-11 place-items-center rounded-full bg-[#1E1B2E] text-white" onClick={() => nudge(-30)}><RotateCcw aria-hidden className="h-5 w-5" strokeWidth={1.9} /></button>
          <button type="button" aria-label="Turn right" className="grid h-11 w-11 place-items-center rounded-full bg-[#1E1B2E] text-white" onClick={() => nudge(30)}><RotateCw aria-hidden className="h-5 w-5" strokeWidth={1.9} /></button>
        </div>
      )}
    </div>
  );
});
/** One table for each gift. Kept for the next gift, it would swap that one's picture for the last one's model, already on its way out, and show nothing. */
const GiftTurntable = forwardRef<TurntableHandle, GiftTurntableProps>(function GiftTurntable(p, handle) { return <Table key={p.giftId} ref={handle} {...p} />; });
export default GiftTurntable;
