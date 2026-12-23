/** The only touch file that imports three. Load it with next/dynamic; never re-export it from index.ts. */
import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useThree } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GiftAsset, type GiftAssetData } from '@/components/live-effects/glb/useGiftModel';
import { modelUrl } from '@/components/live-effects/glb/manifest';
import { isIOS } from '@/components/live-effects/glb/capability';
import { useStageStore, selectStageActive } from '@/components/live-effects/glb/stageStore';
import { getGift } from '@/lib/liveEffects/catalog';
import { poseFor, type GiftPose } from '@/lib/touch/giftPose';
import type { Quat } from '@/lib/touch/spin';

interface Props {
  giftId: string;
  /** Turned this far, around the screen's axes, from the view in the gift's picture. */
  pose: MutableRefObject<Quat>;
  /** 0 as the picture, 1 lit up for a celebration. */
  shine?: number;
  /** Filled with a function that draws one frame at the current pose. */
  draw: MutableRefObject<(() => void) | null>;
  onReady: () => void;
  /** The canvas died while in use. Not called for our own release. */
  onLost: () => void;
}
const RAD = Math.PI / 180;
const recent: string[] = [];
function remember(id: string) {
  const at = recent.indexOf(id);
  if (at >= 0) recent.splice(at, 1);
  recent.push(id);
  // The big-gift stage shares this loader cache, so leave it alone while one plays.
  while (recent.length > 2 && !selectStageActive(useStageStore.getState())) {
    const url = modelUrl(recent.shift()!);
    if (url) useGLTF.clear(url);
  }
}

function Room({ look, shine, onLost }: { look: GiftPose; shine: number; onLost: () => void }) {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    // React Three Fiber kills the context itself about 500 ms after unmount. By then this listener is gone,
    // so only a real loss is reported.
    const lost = (e: Event) => { e.preventDefault(); onLost(); };
    el.addEventListener('webglcontextlost', lost);
    return () => el.removeEventListener('webglcontextlost', lost);
  }, [gl, onLost]);
  useEffect(() => {
    const gen = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = gen.fromScene(room, 0.04);
    scene.environment = target.texture;
    return () => { scene.environment = null; target.dispose(); gen.dispose(); room.dispose(); };
  }, [gl, scene]);
  useEffect(() => {
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.toneMappingExposure = look.exposure * (1 + 0.3 * shine);
    scene.environmentIntensity = look.env;
    invalidate();
  }, [gl, scene, look, shine, invalidate]);
  return null;
}

/**
 * Tune this mount's own materials to the picture, and free everything with the canvas. Shapes and textures
 * are shared through the loader cache, and each keeps a link to every renderer that drew it, which would hold
 * on to dead canvases. Disposing cuts those links; the shared copy stays usable and is uploaded again if needed.
 */
function dress(asset: GiftAssetData, look: GiftPose, shine: number) {
  const made = new Set<{ dispose: () => void }>();
  asset.object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    made.add(mesh.geometry);
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshPhysicalMaterial[];
    mats.forEach((m) => { m.metalness = look.metal; m.emissiveIntensity = look.paint + 0.25 * shine; made.add(m); if (m.map) made.add(m.map); });
  });
  return () => made.forEach((m) => m.dispose());
}

function Model({ asset, look, pose, draw, shine = 0, onReady, onLost }: Props & { asset: GiftAssetData; look: GiftPose }) {
  const g = useRef<THREE.Group>(null);
  const { invalidate } = useThree();
  useEffect(() => dress(asset, look, shine), [asset, look, shine]);
  useEffect(() => {
    if (asset.source !== 'glb') { onLost(); return; } // never show a stand-in shape as the gift
    const own = new THREE.Quaternion().setFromEuler(new THREE.Euler(look.pitch * RAD, look.yaw * RAD, look.roll * RAD));
    draw.current = () => {
      g.current?.quaternion.fromArray(pose.current).multiply(own);
      invalidate();
    };
    draw.current();
    let r = requestAnimationFrame(() => { r = requestAnimationFrame(onReady); });
    return () => { cancelAnimationFrame(r); draw.current = null; };
  }, [asset, look, pose, draw, invalidate, onReady, onLost]);
  return <group ref={g} position={[look.x, look.y, 0]} scale={look.scale} dispose={null}><primitive object={asset.object} /></group>;
}

export default function TouchCanvas(p: Props) {
  const look = useMemo(() => poseFor(p.giftId), [p.giftId]);
  useEffect(() => remember(p.giftId), [p.giftId]);
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, isIOS() ? 1.5 : 1.75]}
      // Its real size, not the size it happens to be drawn at: a gift flies in small, and nothing measures again.
      resize={{ scroll: false, offsetSize: true, debounce: { scroll: 0, resize: 0 } }}
      camera={{ position: [0, 0, 3.1], fov: 24, near: 0.1, far: 10 }}
      gl={{ alpha: true, antialias: true, stencil: false }}
      style={{ background: 'transparent', pointerEvents: 'none' }}
    >
      <Room look={look} shine={p.shine ?? 0} onLost={p.onLost} />
      <directionalLight position={[2, 3, 4]} intensity={look.key * (1 + 0.25 * (p.shine ?? 0))} color={look.keyRgb} />
      <ambientLight intensity={look.fill} color={look.fillRgb} />
      <GiftAsset id={p.giftId} fallbackTint={getGift(p.giftId).color}>
        {(asset) => <Model {...p} look={look} asset={asset} />}
      </GiftAsset>
    </Canvas>
  );
}
