/** The only touch file that imports three. Load it with next/dynamic; never re-export it from index.ts. */
import { useEffect, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useThree } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GiftAsset, type GiftAssetData } from '@/components/live-effects/glb/useGiftModel';
import { modelUrl } from '@/components/live-effects/glb/manifest';
import { isIOS } from '@/components/live-effects/glb/capability';
import { useStageStore, selectStageActive } from '@/components/live-effects/glb/stageStore';
import { getGift } from '@/lib/liveEffects/catalog';

export interface TurnPose { yaw: number; pitch: number }
interface Props {
  giftId: string;
  pose: MutableRefObject<TurnPose>;
  /** Filled with a function that draws one frame at the current pose. */
  draw: MutableRefObject<(() => void) | null>;
  onReady: () => void;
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

function Room() {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    const gen = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = gen.fromScene(room, 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = 0.6;
    invalidate();
    return () => { scene.environment = null; target.dispose(); gen.dispose(); room.dispose(); };
  }, [gl, scene, invalidate]);
  return null;
}

function Model({ asset, pose, draw, onReady, onLost }: Props & { asset: GiftAssetData }) {
  const g = useRef<THREE.Group>(null);
  const { invalidate } = useThree();
  useEffect(() => {
    if (asset.source !== 'glb') { onLost(); return; } // never show a stand-in shape as the gift
    draw.current = () => {
      g.current?.rotation.set(pose.current.pitch * RAD, pose.current.yaw * RAD, 0);
      invalidate();
    };
    draw.current();
    const r = requestAnimationFrame(() => requestAnimationFrame(onReady));
    return () => { cancelAnimationFrame(r); draw.current = null; };
  }, [asset, pose, draw, invalidate, onReady, onLost]);
  return <group ref={g} dispose={null}><primitive object={asset.object} /></group>;
}

export default function TouchCanvas(p: Props) {
  useEffect(() => remember(p.giftId), [p.giftId]);
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, isIOS() ? 1.5 : 1.75]}
      resize={{ scroll: false, debounce: { scroll: 0, resize: 0 } }}
      camera={{ position: [0, 0, 3.1], fov: 24, near: 0.1, far: 10 }}
      gl={{ alpha: true, antialias: true, stencil: false }}
      style={{ background: 'transparent', pointerEvents: 'none' }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.15;
        gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); p.onLost(); });
      }}
    >
      <Room />
      <directionalLight position={[2, 3, 4]} intensity={1.6} />
      <GiftAsset id={p.giftId} fallbackTint={getGift(p.giftId).color}>
        {(asset) => <Model {...p} asset={asset} />}
      </GiftAsset>
    </Canvas>
  );
}
