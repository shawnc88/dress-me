/**
 * sweep — Spotlight (200). The lamp enters from the left, sweeps across the
 * upper half throwing a volumetric cone, lands centre for 400 ms, and exits
 * right. 1.5 s total.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld } from '../anchors';
import { SWEEP, easeInCubic, easeOutCubic, envelope, lerp, phase } from '../choreography';
import { SpotCone } from '../fx/SpotCone';
import { Flash } from '../fx/Sprites';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

export function SweepScene({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const group = useRef<THREE.Group>(null);
  const beam = useRef(0);
  const from = useMemo(() => anchorToWorld(SWEEP.from, vw, vh), [vw, vh]);
  const land = useMemo(() => anchorToWorld(SWEEP.land, vw, vh), [vw, vh]);
  const to = useMemo(() => anchorToWorld(SWEEP.to, vw, vh), [vw, vh]);
  const size = 0.3 * vw * SWEEP.scale;

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const t = getT();
    let x: number;
    let y: number;
    if (t < SWEEP.enter) {
      const p = easeOutCubic(phase(t, 0, SWEEP.enter));
      x = lerp(from.x, land.x, p);
      y = lerp(from.y, land.y, p) + Math.sin(p * Math.PI) * 0.25;
    } else if (t < SWEEP.enter + SWEEP.hold) {
      x = land.x;
      y = land.y + Math.sin((t - SWEEP.enter) / 90) * 0.012;
    } else {
      const p = easeInCubic(phase(t, SWEEP.enter + SWEEP.hold, SWEEP.exit));
      x = lerp(land.x, to.x, p);
      y = lerp(land.y, to.y, p) - Math.sin(p * Math.PI) * 0.2;
    }
    g.position.set(x, y, 0);
    g.scale.setScalar(size);
    // Aim the lamp at the room centre as it passes — head turns to follow the throw.
    g.rotation.y = SWEEP.baseYawRad - Math.atan2(x, 3.2) * 0.6;
    g.rotation.z = Math.sin(t / 400) * 0.05;
    g.rotation.x = 0.12;
    g.visible = t >= 0 && t <= SWEEP.total;
    beam.current = envelope(phase(t, 60, SWEEP.total - 120), 0.22, 0.28);
  });

  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => (
        <>
          <group ref={group} position={from} scale={size}>
            <primitive object={asset.object} />
            {/* Placeholder only: a hot lens disc so the housing reads as a lamp. The authored model paints its own. */}
            {asset.source === 'placeholder' && (
              <mesh position={[0, 0.08, 0.44]} rotation={[0.35, 0, 0]}>
                <circleGeometry args={[0.3, 32]} />
                <meshBasicMaterial color="#FFF3D0" toneMapped={false} />
              </mesh>
            )}
          </group>
          {/* Lamp key — the ~1.6 exposure the asset lane tuned the spotlight for, as light rather than a global bump. */}
          <directionalLight position={[SWEEP.lightFrom[0] * 4, SWEEP.lightFrom[1] * 4, SWEEP.lightFrom[2] * 4]} intensity={1.6} color="#FFE9C2" />
          {/*
            The throw is warm white, NOT the gift's ember tint. A saturated
            orange cone at this opacity reads as a hazard lamp, not a theatre
            spot — the ember belongs in the housing's key and the landing
            flash, where it warms the light instead of colouring it.
          */}
          <SpotCone parent={group} color="#FFE6B8" length={vh * 0.62} radius={vw * 0.3} intensity={beam} />
          <Flash getT={getT} start={SWEEP.enter - 60} len={300} position={[land.x, land.y, 0.2]} color="#FFE2B0" size={size * 2.4} />
        </>
      )}
    </GiftAsset>
  );
}
