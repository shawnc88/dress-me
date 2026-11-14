/**
 * Motes — a trail of small gold glows left along a moving object's path
 * (entrances). Spawned at staggered times from the path function, each fades
 * and drifts up over `moteLife`.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { glowTexture } from '../textures';
import { additiveSprite } from '../materials';
import { clamp01 } from '../choreography';

interface Props {
  getT: () => number;
  /** Position along the path at a given ms. */
  pathAt: (ms: number, out: THREE.Vector3) => THREE.Vector3;
  count: number;
  start: number;
  end: number;
  life: number;
  color: string;
  size?: number;
}

export function Motes({ getT, pathAt, count, start, end, life, color, size = 0.22 }: Props) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useMemo(() => additiveSprite(glowTexture(), color, 0.9), [color]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmp = useMemo(() => new THREE.Vector3(), []);
  const seeds = useMemo(() => Array.from({ length: count }, (_, i) => ({ born: start + ((end - start) * i) / count, dx: (Math.random() - 0.5) * 0.25, dy: 0.18 + Math.random() * 0.25, s: 0.6 + Math.random() * 0.8 })), [count, start, end]);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const t = getT();
    let any = false;
    for (let i = 0; i < count; i++) {
      const s = seeds[i];
      const age = (t - s.born) / life;
      const alive = age > 0 && age < 1;
      if (alive) {
        pathAt(s.born, tmp);
        dummy.position.set(tmp.x + s.dx * age, tmp.y + s.dy * age, tmp.z - 0.15);
        dummy.scale.setScalar(size * s.s * (1 - clamp01(age)) * (0.6 + 0.4 * Math.sin(age * Math.PI)));
        any = true;
      } else {
        dummy.scale.setScalar(0);
      }
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    }
    m.visible = any;
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} material={mat} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
    </instancedMesh>
  );
}
