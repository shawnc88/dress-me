/**
 * Diamond pin — a slow 10 s rotation in the pinned banner's slot. Rendered in
 * the SAME canvas, anchored to the slot the overlay measured, instead of a
 * second WebGL context or a baked sprite sheet: a second context costs real
 * memory on iOS and a sprite sheet needs a bake step the asset lane has not
 * shipped; one extra 500-triangle mesh in a canvas that is already up costs
 * nothing measurable.
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld } from '../anchors';
import { PIN } from '../choreography';
import type { Pin, PinAnchor } from '../stageStore';

interface Props {
  pin: Pin;
  anchor: PinAnchor;
  vw: number;
  vh: number;
}

export function PinnedDiamond({ pin, anchor, vw, vh }: Props) {
  const group = useRef<THREE.Group>(null);
  const tmp = useRef(new THREE.Vector3());
  // Same clock as every other scene, so the lab's freeze stops the pin too.
  const getT = useSceneTime(pin.until - PIN.duration);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    anchorToWorld(anchor, vw, vh, tmp.current);
    g.position.copy(tmp.current);
    g.position.z = 0.5;
    g.scale.setScalar(anchor.sizeFrac * vw * 0.9);
    const sec = getT() / 1000;
    g.rotation.set(0.45, sec * PIN.yawPerSecond, 0);
  });
  return (
    <GiftAsset id={pin.giftId} fallbackTint="#22E0D6">
      {(asset) => (
        <group ref={group} scale={0.0001}>
          <primitive object={asset.object} />
        </group>
      )}
    </GiftAsset>
  );
}
