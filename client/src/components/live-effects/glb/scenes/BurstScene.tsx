/**
 * burst — Rose (10), Star (50). The model pops in bottom-right with an
 * overshoot spring (0 → 1.15 → 1), yaws a full turn over 1.2 s, a ring of
 * 24 sparkles expands, a soft light flashes. The sender chip is the 2D
 * layer's job.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld } from '../anchors';
import { BURST, clamp01, easeInCubic, phase, springOvershoot } from '../choreography';
import { Flash, SparkleRing, FollowGlow } from '../fx/Sprites';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

export function BurstScene({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const group = useRef<THREE.Group>(null);
  const light = useRef<THREE.PointLight>(null);
  const at = useMemo(() => anchorToWorld(BURST.at, vw, vh), [vw, vh]);
  const size = 0.32 * vw * BURST.scale;

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const t = getT();
    const pop = springOvershoot(phase(t, 0, BURST.pop));
    const out = 1 - easeInCubic(phase(t, BURST.total - BURST.dissolve, BURST.dissolve));
    const s = size * pop * out;
    g.visible = s > 0.001;
    g.scale.setScalar(Math.max(s, 0.0001));
    g.position.set(at.x, at.y + (1 - out) * 0.4, 0);
    g.rotation.y = clamp01(t / BURST.yaw) * Math.PI * 2 + 0.2;
    g.rotation.x = Math.sin(t / 600) * 0.12 - 0.1;
    if (light.current) light.current.intensity = Math.sin(clamp01(t / BURST.flash) * Math.PI) * 10 + 1.2 * out;
  });

  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => (
        <>
          <group ref={group} position={at} scale={0.0001}>
            <primitive object={asset.object} />
          </group>
          <FollowGlow target={group} color={asset.tint} size={2.4} opacity={0.5} />
          <pointLight ref={light} position={[at.x, at.y + 0.3, 1.3]} color={asset.tint} intensity={0} distance={5} decay={2} />
          <Flash getT={getT} start={40} len={BURST.flash} position={at} color={asset.tint} size={size * 2.2} />
          <SparkleRing getT={getT} start={90} len={BURST.ring} position={at} color={asset.id === 'outfit' ? '#FFE9BE' : '#FFD2E6'} count={BURST.ringCount} radius={size * 1.6} />
        </>
      )}
    </GiftAsset>
  );
}
