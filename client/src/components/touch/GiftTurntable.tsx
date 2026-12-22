import dynamic from 'next/dynamic';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CANVAS_IDLE, FLAT_TILT_MAX, PITCH_MAX, TURN_GAIN, V_MAX } from '@/lib/touch/constants';
import { decay, rubber, clamp } from '@/lib/touch/physics';
import { run } from '@/lib/touch/frameLoop';
import { useTouchDrag } from '@/lib/touch/useTouchDrag';
import { useReducedMotionSafe } from '@/lib/touch/useReducedMotionSafe';
import { MODELLESS, loadManifest, thumbUrl } from '@/components/live-effects/glb/manifest';
import { detectCapability } from '@/components/live-effects/glb/capability';
import { useStageStore, selectStageActive } from '@/components/live-effects/glb/stageStore';
import type { TurnPose } from './TouchCanvas';

const TouchCanvas = dynamic(() => import('./TouchCanvas'), { ssr: false });

/** One canvas in the app: the newest turntable to ask gets it, the last one goes back to its image. */
let dropOwner: (() => void) | null = null;
const FADE = 120; // ms, picture to model and back
/** A flat picture has no back, so it only leans; the lean fades out past the limit. */
const lean = (n: number) => FLAT_TILT_MAX * Math.sin(clamp(n, -90, 90) * (Math.PI / 180));

export interface TurntableHandle {
  grab: () => void;
  turn: (dx: number, dy: number) => void;
  letGo: (vx: number) => void;
  /** Ease back to the picture's angle, for example while the gift is lifted. The model stays ready. */
  rest: () => void;
}
export interface GiftTurntableProps {
  giftId: string;
  label: string;
  size?: number;
  /** False when a parent (ThrowToSend) owns the finger and drives the handle. */
  interactive?: boolean;
  poster?: string;
  /** Visible turn buttons, for the inspector. */
  buttons?: boolean;
  onReady?: () => void;
}
const saveData = () => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

const GiftTurntable = forwardRef<TurntableHandle, GiftTurntableProps>(function GiftTurntable(
  { giftId, label, size = 160, interactive = true, poster, buttons, onReady }, handle) {
  const reduced = useReducedMotionSafe();
  const stageBusy = useStageStore(selectStageActive);
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const pose = useRef<TurnPose>({ yaw: 0, pitch: 0 });
  const view = useRef<TurnPose>({ yaw: 0, pitch: 0 }); // what the model shows: the picture's lean, blending into pose
  const blend = useRef(0);
  const draw = useRef<(() => void) | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLElement | null>(null);
  const spin = useRef({ v: 0, held: false, from: { yaw: 0, pitch: 0 }, stop: () => {} });
  const idle = useRef<ReturnType<typeof setTimeout>>();
  const wish = useRef(0); // a drop cancels a wake that is still waiting for the manifest
  const flat = MODELLESS.has(giftId) || broken;

  const paint = useCallback(() => {
    const p = pose.current, k = blend.current, flatYaw = lean(p.yaw), flatPitch = lean(p.pitch);
    view.current.yaw = flatYaw + (p.yaw - flatYaw) * k;
    view.current.pitch = flatPitch + (p.pitch - flatPitch) * k;
    draw.current?.();
    if (img.current) img.current.style.transform = `perspective(600px) rotateX(${-flatPitch}deg) rotateY(${flatYaw}deg)`;
  }, []);

  /** Now, without ceremony: nobody can see it, or something else needs the graphics memory. */
  const drop = useCallback(() => {
    clearTimeout(idle.current);
    wish.current++;
    spin.current.stop();
    setLive(false); setReady(false);
    pose.current = { yaw: 0, pitch: 0 };
    blend.current = 0;
    spin.current.v = 0;
    paint();
    if (dropOwner === drop) dropOwner = null;
  }, [paint]);
  const lost = useCallback(() => { setBroken(true); drop(); }, [drop]);

  /** Turn home the short way, then call back. */
  const goHome = useCallback((then?: () => void) => {
    const s = spin.current, p = pose.current;
    s.stop(); s.v = 0;
    p.yaw = ((((p.yaw + 180) % 360) + 360) % 360) - 180;
    if (reduced) { p.yaw = p.pitch = 0; paint(); then?.(); return; }
    s.stop = run((dt) => {
      const k = Math.exp(-dt / 90);
      p.yaw *= k; p.pitch *= k;
      const done = Math.abs(p.yaw) < 0.2 && Math.abs(p.pitch) < 0.2;
      if (done) p.yaw = p.pitch = 0;
      paint();
      if (done) then?.();
      return !done;
    });
  }, [reduced, paint]);

  // Starts whenever the finger is gone, never while it holds the gift.
  const countIdle = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => goHome(() => {
      setReady(false); // the picture fades in over the same view, then the canvas goes
      idle.current = setTimeout(drop, FADE * 2 + 40);
    }), CANVAS_IDLE);
  }, [goHome, drop]);

  const wake = useCallback(() => {
    clearTimeout(idle.current);
    if (live) { if (draw.current) setReady(true); return; }
    if (flat || saveData() || selectStageActive(useStageStore.getState()) || detectCapability() !== 'glb') return;
    const mine = ++wish.current;
    void loadManifest().then(() => {
      if (mine !== wish.current || !box.current?.isConnected || selectStageActive(useStageStore.getState())) return;
      if (dropOwner !== drop) { dropOwner?.(); dropOwner = drop; }
      setLive(true);
    });
  }, [flat, live, drop]);

  useEffect(() => { if (stageBusy) drop(); }, [stageBusy, drop]);
  useEffect(() => { setBroken(false); return drop; }, [giftId, drop]);
  useEffect(() => {
    if (!ready) return;
    // The model appears leaning exactly as the picture did, then catches up with the finger.
    if (reduced) { blend.current = 1; paint(); return; }
    return run((dt) => { blend.current = Math.min(1, blend.current + dt / 180); paint(); return blend.current < 1; });
  }, [ready, reduced, paint]);
  useEffect(() => {
    if (!box.current) return;
    const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) drop(); });
    io.observe(box.current);
    const hide = () => { if (document.hidden) drop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', hide); };
  }, [drop]);

  const grab = useCallback(() => {
    const s = spin.current;
    s.stop(); s.v = 0; s.held = true; s.from = { ...pose.current };
    wake();
  }, [wake]);
  const turn = useCallback((dx: number, dy: number) => {
    const f = spin.current.from;
    const yaw = f.yaw + dx * TURN_GAIN;
    pose.current = {
      yaw: flat ? rubber(yaw, -90, 90) : yaw,
      pitch: clamp(rubber(f.pitch + dy * TURN_GAIN, -PITCH_MAX, PITCH_MAX), -PITCH_MAX - 6, PITCH_MAX + 6),
    };
    paint();
  }, [flat, paint]);
  const letGo = useCallback((vx: number) => {
    const s = spin.current;
    s.held = false;
    countIdle();
    s.v = reduced ? 0 : clamp(vx, -V_MAX, V_MAX) * TURN_GAIN;
    if (reduced) return;
    s.stop();
    s.stop = run((dt) => {
      const r = decay(s.v, dt);
      s.v = r.v;
      const p = pose.current;
      p.yaw += r.moved;
      if (flat) p.yaw *= Math.exp(-dt / 220);
      p.pitch *= Math.exp(-dt / 260);
      paint();
      return s.v !== 0 || Math.abs(p.pitch) > 0.1 || (flat && Math.abs(p.yaw) > 0.1);
    });
  }, [reduced, flat, paint, countIdle]);
  const rest = useCallback(() => { spin.current.held = false; countIdle(); goHome(); }, [countIdle, goHome]);
  useImperativeHandle(handle, () => ({ grab, turn, letGo, rest }), [grab, turn, letGo, rest]);

  const step = (deg: number) => { grab(); spin.current.held = false; countIdle(); pose.current.yaw += deg; paint(); };
  const drag = useTouchDrag({
    disabled: !interactive,
    accept: (dx, dy) => Math.abs(dx) >= Math.abs(dy),
    onPress: grab,
    onStart: grab,
    onMove: (i) => turn(i.dx, i.dy),
    onEnd: (i) => letGo(i.vx),
    onCancel: () => letGo(0),
  });
  const setBox = useCallback((el: HTMLDivElement | null) => { box.current = el; drag.ref(el); }, [drag.ref]);
  const told = useRef(onReady); told.current = onReady;
  const shown = useCallback(() => { setReady(true); told.current?.(); }, []);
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
          if (e.key === 'ArrowLeft') step(-15);
          else if (e.key === 'ArrowRight') step(15);
          else if (e.key === 'Home') goHome();
          else return;
          e.preventDefault();
        }}
        className="relative select-none rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-gold-400"
        style={{ width: size, height: size, touchAction: interactive ? 'pan-y' : undefined, WebkitTouchCallout: 'none', cursor: 'grab' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} src={src} alt="" draggable={false} width={size} height={size}
          className="absolute inset-0 h-full w-full object-contain"
          style={{ opacity: ready ? 0 : 1, transition: `opacity ${FADE}ms linear ${ready ? FADE : 0}ms` }} />
        {live && (
          // One covers the other before that one goes, so the gift never turns see-through.
          <div className="absolute inset-0" style={{ opacity: ready ? 1 : 0, transition: `opacity ${FADE}ms linear ${ready ? 0 : FADE}ms` }}>
            <TouchCanvas giftId={giftId} pose={view} draw={draw} onLost={lost} onReady={shown} />
          </div>
        )}
      </div>
      {buttons && (
        <div className="flex gap-2">
          <button type="button" className="h-11 rounded-full bg-[#1E1B2E] px-4 text-[14px] font-semibold text-white" onClick={() => step(-30)}>Turn left</button>
          <button type="button" className="h-11 rounded-full bg-[#1E1B2E] px-4 text-[14px] font-semibold text-white" onClick={() => step(30)}>Turn right</button>
        </div>
      )}
    </div>
  );
});
export default GiftTurntable;
