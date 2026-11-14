/**
 * GlbGiftStage — ONE R3F Canvas, mounted only while a GLB gift, a 3D
 * entrance or the diamond pin is alive. Zero idle WebGL. Transparent over the
 * live video, pointer-events none, dpr capped (1.5 on iOS, 1.75 elsewhere).
 *
 * Why gold finally reads as metal here: every physical material reflects a
 * RoomEnvironment PMREM (generated once, no HDRI fetch) at 0.42 intensity —
 * the same rig the asset lane rendered the panel thumbnails with, so tiles
 * and reveals read as one system: key #FFD98E, rim #F5C044, ember point
 * #FF6A3D, night-indigo hemisphere, ACES at exposure 1.15. Bloom runs ONLY
 * while a takeover is on screen; the camera dollies in 8 % with a 1.5° tilt
 * for takeovers and eases back.
 *
 * Fallbacks (decided in stageStore / capability.ts): WebGL missing, device
 * memory < 3 GB or a lost context → the Lottie path; prefers-reduced-motion →
 * a single resting frame with a 600 ms fade.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useStageStore, selectStageActive, selectEffectiveCapability, type GiftPlay } from './stageStore';
import { isIOS } from './capability';
import { TAKEOVER, isTakeover } from './choreography';
import { useViewportUnits } from './anchors';
import { FloatScene } from './scenes/FloatScene';
import { BurstScene } from './scenes/BurstScene';
import { SweepScene } from './scenes/SweepScene';
import { FireworksScene } from './scenes/FireworksScene';
import { TakeoverScene } from './scenes/TakeoverScene';
import { RainScene } from './scenes/RainScene';
import { EntranceScene } from './scenes/EntranceScene';
import { StaticScene } from './scenes/StaticScene';
import { PinnedDiamond } from './scenes/PinnedDiamond';

const BASE_Z = 8;
const FOV = 40;

/* ───────────────────────── rig ───────────────────────── */

const ENV_INTENSITY = 0.42;

function StageEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const setEnvState = useStageStore((s) => s.setEnvState);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      const pmrem = new THREE.PMREMGenerator(gl);
      const room = new RoomEnvironment();
      target = pmrem.fromScene(room, 0.04);
      scene.environment = target.texture;
      scene.environmentIntensity = ENV_INTENSITY;
      pmrem.dispose();
      setEnvState('ok');
    } catch {
      // Without this map the gold gifts have no diffuse and no reflection to
      // return: a Crown renders as a pure black silhouette. That is the worst
      // possible outcome for a 500-thread gift and it is invisible in logs, so
      // the failure is recorded and the Effects Lab prints it.
      scene.environment = null;
      setEnvState('failed');
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene, setEnvState]);
  return null;
}

function LightRig({ diamond }: { diamond: boolean }) {
  return (
    <>
      {/* night-indigo hemisphere — ground never goes black */}
      <hemisphereLight args={['#4A3B8C', '#120E22', 0.55]} />
      {/* warm key */}
      <directionalLight position={[3, 5, 6]} intensity={2.3} color="#FFD98E" />
      {/* gold rim from behind-left */}
      <directionalLight position={[-4, 2, -3]} intensity={1.7} color="#F5C044" />
      {/* ember point — low front-right */}
      <pointLight position={[2.5, -2.2, 3.5]} intensity={6} color="#FF6A3D" distance={12} decay={2} />
      {/* cyan kicker — diamond only */}
      {diamond && <spotLight position={[-3, 1, 5]} intensity={40} color="#22E0D6" angle={0.7} penumbra={0.9} distance={14} decay={2} />}
    </>
  );
}

function CameraRig({ takeover }: { takeover: boolean }) {
  const camera = useThree((s) => s.camera);
  useFrame((_, dt) => {
    const goalZ = takeover ? BASE_Z * (1 - TAKEOVER.cameraDolly) : BASE_Z;
    const goalTilt = takeover ? TAKEOVER.cameraTiltRad : 0;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 5.5);
    camera.position.z += (goalZ - camera.position.z) * k;
    camera.rotation.z += (goalTilt - camera.rotation.z) * k;
  });
  return null;
}

/* ───────────────────────── dispatch ───────────────────────── */

function GiftSceneFor({ play, vw, vh }: { play: GiftPlay; vw: number; vh: number }) {
  if (play.mode === 'static') return <StaticScene play={play} vw={vw} vh={vh} />;
  const rain = play.rain > 0;
  // Fireworks has no model: particles at every rung, bigger when boosted.
  if (play.gift.id === 'fireworks') return <FireworksScene play={play} vw={vw} vh={vh} />;
  switch (play.rung) {
    case 'float':
      return rain ? <RainScene play={play} vw={vw} vh={vh} /> : <FloatScene play={play} vw={vw} vh={vh} />;
    case 'burst':
      return rain ? <RainScene play={play} vw={vw} vh={vh} /> : <BurstScene play={play} vw={vw} vh={vh} />;
    case 'sweep':
      return (
        <>
          <SweepScene play={play} vw={vw} vh={vh} />
          {rain && <RainScene play={play} vw={vw} vh={vh} layered />}
        </>
      );
    default:
      return (
        <>
          <TakeoverScene play={play} vw={vw} vh={vh} />
          {rain && <RainScene play={play} vw={vw} vh={vh} layered />}
        </>
      );
  }
}

function StageContent() {
  const plays = useStageStore((s) => s.plays);
  const entrances = useStageStore((s) => s.entrances3d);
  const pin = useStageStore((s) => s.pin);
  const pinAnchor = useStageStore((s) => s.pinAnchor);
  const { vw, vh } = useViewportUnits();
  const takeover = plays.some((p) => isTakeover(p.rung) && p.mode === 'full');
  const diamond = plays.some((p) => p.gift.id === 'diamond');
  const bloom = takeover; // only on takeover / takeover-pin — the GPU budget rule

  return (
    <>
      <StageEnvironment />
      <LightRig diamond={diamond} />
      <CameraRig takeover={takeover} />
      <Suspense fallback={null}>
        {plays.map((p) => (
          <GiftSceneFor key={p.key} play={p} vw={vw} vh={vh} />
        ))}
        {entrances.map((e) =>
          e.mode === 'static' ? null : <EntranceScene key={e.key} play={e} vw={vw} vh={vh} />
        )}
        {pin && pinAnchor && <PinnedDiamond pin={pin} anchor={pinAnchor} vw={vw} vh={vh} />}
      </Suspense>
      {bloom && (
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom luminanceThreshold={0.6} luminanceSmoothing={0.25} intensity={1.2} mipmapBlur />
        </EffectComposer>
      )}
    </>
  );
}

/* ───────────────────────── canvas ───────────────────────── */

export function GlbGiftStage() {
  const active = useStageStore(selectStageActive);
  const capability = useStageStore(selectEffectiveCapability);
  const staticOnly = useStageStore((s) => s.plays.length > 0 && s.plays.every((p) => p.mode === 'static'));
  const contextLost = useStageStore((s) => s.contextLost);
  const maxDpr = useMemo(() => (isIOS() ? 1.5 : 1.75), []);
  const lostRef = useRef(false);
  const on = active && capability === 'glb';
  // Reduced motion: keep the container 600 ms after the play ends so the still can fade out.
  const mounted = useFadeMount(on, staticOnly ? 600 : 0);

  if (!mounted) return null;

  return (
    <div
      className="absolute inset-0 z-[43] pointer-events-none"
      aria-hidden
      style={{
        opacity: on ? 1 : 0,
        transition: staticOnly ? 'opacity 600ms ease-out' : 'opacity 120ms ease-out',
      }}
    >
      <Canvas
        dpr={[1, maxDpr]}
        frameloop="always"
        /*
         * R3F defaults to a 50 ms debounce on its resize measurement and
         * listens for scroll. Both are wrong here: the stage mounts the
         * instant a gift lands, so a debounce is 50 ms of blank canvas at the
         * front of a 450 ms pop — the reveal visibly starts late — and an
         * overlay pinned to the video never scrolls.
         */
        resize={{ scroll: false, debounce: { scroll: 0, resize: 0 } }}
        camera={{ position: [0, 0, BASE_Z], fov: FOV, near: 0.1, far: 40 }}
        gl={{
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
          stencil: false,
          depth: true,
          premultipliedAlpha: true,
        }}
        style={{ background: 'transparent' }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.15;
          gl.setClearColor(0x000000, 0);
          gl.domElement.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            if (lostRef.current) return;
            lostRef.current = true;
            contextLost();
          });
        }}
      >
        <StageContent />
      </Canvas>
    </div>
  );
}

/** Mount immediately when `on`; after it drops, stay mounted `holdMs` for the fade-out. */
function useFadeMount(on: boolean, holdMs: number): boolean {
  const [mounted, setMounted] = useState(on);
  useEffect(() => {
    if (on) {
      setMounted(true);
      return;
    }
    if (holdMs <= 0) {
      setMounted(false);
      return;
    }
    const t = setTimeout(() => setMounted(false), holdMs);
    return () => clearTimeout(t);
  }, [on, holdMs]);
  return mounted;
}

export default GlbGiftStage;
