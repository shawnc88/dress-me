/**
 * Quantity / combo rain — ×10 arcs ten instances in; ×99 rains ninety-nine
 * over 2.4 s with per-instance rotation. ONE InstancedMesh of the gift's
 * geometry, never N scenes.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { RAIN, clamp01, easeOutCubic } from '../choreography';
import type { GiftPlay, RainSize } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
  /** Layered under a takeover — lighter, so the hero stays the hero. */
  layered?: boolean;
}

export function RainScene({ play, vw, vh, layered = false }: Props) {
  const getT = useSceneTime(play.startedAt);
  const size: RainSize = play.rain === 0 ? 10 : play.rain;
  const count = size;
  const cfg = size === 99 ? RAIN.ninetyNine : RAIN.ten;
  const instScale = RAIN.instanceScale[size] * vw * (layered ? 0.7 : 1);
  const ref = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const drops = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const side = i % 2 === 0 ? -1 : 1;
        return {
          born: i * cfg.stagger + Math.random() * cfg.stagger * 0.5,
          x0: size === 99 ? (Math.random() - 0.5) * vw * 1.1 : side * vw * 0.75,
          x1: size === 99 ? (Math.random() - 0.5) * vw * 1.1 : (Math.random() - 0.5) * vw * 0.7,
          y0: vh * 0.6 + Math.random() * vh * 0.2,
          y1: size === 99 ? -vh * 0.65 : -vh * 0.05 + (Math.random() - 0.5) * vh * 0.25,
          rx: Math.random() * Math.PI * 2,
          ry: Math.random() * Math.PI * 2,
          sx: (Math.random() - 0.5) * 6,
          sy: (Math.random() - 0.5) * 7,
          s: 0.75 + Math.random() * 0.5,
          z: (Math.random() - 0.5) * 1.2,
        };
      }),
    [count, cfg.stagger, size, vw, vh]
  );

  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const t = getT();
    for (let i = 0; i < count; i++) {
      const d = drops[i];
      const life = size === 99 ? RAIN.fall : RAIN.ten.total - d.born;
      const p = clamp01((t - d.born) / life);
      if (p <= 0 || p >= 1) {
        dummy.scale.setScalar(0);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        continue;
      }
      let x: number;
      let y: number;
      if (size === 99) {
        x = d.x0 + (d.x1 - d.x0) * p;
        y = d.y0 + (d.y1 - d.y0) * (p * p * 0.7 + p * 0.3);
      } else {
        const e = easeOutCubic(p);
        x = d.x0 + (d.x1 - d.x0) * e;
        y = d.y0 + (d.y1 - d.y0) * e + Math.sin(p * Math.PI) * RAIN.ten.arc * vh * 0.5;
      }
      const env = p < 0.1 ? p / 0.1 : p > 0.8 ? (1 - p) / 0.2 : 1;
      dummy.position.set(x, y, d.z);
      dummy.rotation.set(d.rx + d.sx * p, d.ry + d.sy * p, 0);
      dummy.scale.setScalar(instScale * d.s * env);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });

  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => <instancedMesh ref={ref} args={[asset.geometry, asset.material, count]} frustumCulled={false} />}
    </GiftAsset>
  );
}
