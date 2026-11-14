/**
 * float — Heart (1). Five to nine small hearts rise from bottom-right over
 * 800 ms with a gentle sway, each with an additive glow behind it. One
 * InstancedMesh for the hearts, one for the glows. No camera move.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld } from '../anchors';
import { FLOAT, clamp01, easeOutCubic } from '../choreography';
import { glowTexture } from '../textures';
import { additiveSprite } from '../materials';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

export function FloatScene({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const count = useMemo(() => FLOAT.count[0] + Math.floor(Math.random() * (FLOAT.count[1] - FLOAT.count[0] + 1)), []);
  const seeds = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        born: i * 95 + Math.random() * 60,
        dx: (Math.random() - 0.5) * 0.3 * vw,
        sway: 1.6 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
        s: 0.75 + Math.random() * 0.6,
        spin: (Math.random() - 0.5) * 1.2,
      })),
    [count, vw]
  );
  const origin = useMemo(() => anchorToWorld(FLOAT.from, vw, vh), [vw, vh]);
  const hearts = useRef<THREE.InstancedMesh>(null);
  const glows = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const glowMat = useMemo(() => additiveSprite(glowTexture(), '#FF4FA3', 0.55), []);
  const size = 0.11 * vw;

  useFrame(() => {
    const h = hearts.current;
    const g = glows.current;
    if (!h || !g) return;
    const t = getT();
    for (let i = 0; i < count; i++) {
      const s = seeds[i];
      const age = (t - s.born) / (FLOAT.total - s.born);
      const alive = age > 0 && age < 1;
      if (!alive) {
        dummy.scale.setScalar(0);
        dummy.updateMatrix();
        h.setMatrixAt(i, dummy.matrix);
        g.setMatrixAt(i, dummy.matrix);
        continue;
      }
      // Rise fast for the first 800 ms, then drift; fade in/out through scale.
      const rise = easeOutCubic(clamp01((t - s.born) / FLOAT.rise)) * FLOAT.riseFraction * vh + age * 0.35 * vh;
      const x = origin.x + s.dx + Math.sin(age * Math.PI * s.sway + s.phase) * FLOAT.swayAmp * vw * 0.5;
      const y = origin.y + rise;
      const env = age < 0.12 ? age / 0.12 : age > 0.7 ? 1 - (age - 0.7) / 0.3 : 1;
      dummy.position.set(x, y, 0);
      dummy.rotation.set(0.15, Math.sin(age * 4 + s.phase) * 0.6, s.spin * age);
      dummy.scale.setScalar(size * s.s * easeOutCubic(env));
      dummy.updateMatrix();
      h.setMatrixAt(i, dummy.matrix);
      dummy.rotation.set(0, 0, 0);
      dummy.position.z = -0.3;
      dummy.scale.setScalar(size * s.s * 2.6 * env);
      dummy.updateMatrix();
      g.setMatrixAt(i, dummy.matrix);
    }
    h.instanceMatrix.needsUpdate = true;
    g.instanceMatrix.needsUpdate = true;
  });

  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => (
        <>
          <instancedMesh ref={hearts} args={[asset.geometry, asset.material, count]} frustumCulled={false} />
          <instancedMesh ref={glows} args={[undefined, undefined, count]} material={glowMat} frustumCulled={false}>
            <planeGeometry args={[1, 1]} />
          </instancedMesh>
        </>
      )}
    </GiftAsset>
  );
}
