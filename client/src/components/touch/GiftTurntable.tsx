import dynamic from 'next/dynamic';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CANVAS_IDLE, FLAT_TILT_MAX, PITCH_MAX, PITCH_REST, TURN_GAIN, V_MAX } from '@/lib/touch/constants';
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

export interface TurntableHandle {
  grab: () => void;
  turn: (dx: number, dy: number) => void;
  letGo: (vx: number) => void;
  reset: () => void;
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
  const draw = useRef<(() => void) | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLElement | null>(null);
  const spin = useRef({ v: 0, held: false, from: { yaw: 0, pitch: 0 }, stop: () => {} });
  const idle = useRef<ReturnType<typeof setTimeout>>();
  const flat = MODELLESS.has(giftId) || broken;

  const paint = useCallback(() => {
    draw.current?.();
    // A flat picture has no back, so it only leans; the lean fades out past the limit.
    const lean = (n: number) => FLAT_TILT_MAX * Math.sin(clamp(n, -90, 90) * (Math.PI / 180));
    if (img.current) img.current.style.transform =
      `perspective(600px) rotateX(${-lean(pose.current.pitch)}deg) rotateY(${lean(pose.current.yaw)}deg)`;
  }, []);

  const drop = useCallback(() => {
    clearTimeout(idle.current);
    setLive(false); setReady(false);
    pose.current = { yaw: 0, pitch: 0 };
    spin.current.v = 0;
    paint();
    if (dropOwner === drop) dropOwner = null;
  }, [paint]);
  const lost = useCallback(() => { setBroken(true); drop(); }, [drop]);
  const wake = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => { if (!spin.current.held) drop(); }, CANVAS_IDLE);
    if (flat || live || saveData() || selectStageActive(useStageStore.getState()) || detectCapability() !== 'glb') return;
    void loadManifest().then(() => {
      if (!box.current?.isConnected) return;
      if (dropOwner !== drop) { dropOwner?.(); dropOwner = drop; }
      setLive(true);
    });
  }, [flat, live, drop]);

  useEffect(() => { if (stageBusy) drop(); }, [stageBusy, drop]);
  useEffect(() => { setBroken(false); return () => { spin.current.stop(); drop(); }; }, [giftId, drop]);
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
    s.v = reduced ? 0 : clamp(vx, -V_MAX, V_MAX) * TURN_GAIN;
    if (reduced) return;
    s.stop();
    s.stop = run((dt) => {
      const r = decay(s.v, dt);
      s.v = r.v;
      const p = pose.current;
      p.yaw += r.moved;
      if (flat) p.yaw *= Math.exp(-dt / 220);
      const rest = flat ? 0 : PITCH_REST;
      p.pitch += (rest - p.pitch) * (1 - Math.exp(-dt / 260));
      paint();
      return s.v !== 0 || Math.abs(p.pitch - rest) > 0.1 || (flat && Math.abs(p.yaw) > 0.1);
    });
  }, [reduced, flat, paint]);
  useImperativeHandle(handle, () => ({ grab, turn, letGo, reset: drop }), [grab, turn, letGo, drop]);

  const step = (deg: number) => { grab(); spin.current.held = false; pose.current.yaw += deg; paint(); };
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
          else if (e.key === 'Home') { pose.current = { yaw: 0, pitch: 0 }; paint(); }
          else return;
          e.preventDefault();
        }}
        className="relative select-none rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[#F5C044]"
        style={{ width: size, height: size, touchAction: interactive ? 'pan-y' : undefined, WebkitTouchCallout: 'none', cursor: 'grab' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} src={src} alt="" draggable={false} width={size} height={size}
          className="absolute inset-0 h-full w-full object-contain transition-opacity duration-100"
          style={{ opacity: ready ? 0 : 1 }} />
        {live && (
          <div className="absolute inset-0 transition-opacity duration-100" style={{ opacity: ready ? 1 : 0 }}>
            <TouchCanvas giftId={giftId} pose={pose} draw={draw} onLost={lost}
              onReady={() => { setReady(true); onReady?.(); }} />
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
