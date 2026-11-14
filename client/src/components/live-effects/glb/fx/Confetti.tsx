/**
 * Gold confetti / motes with physics — ONE InstancedMesh, physical gold so
 * every flake catches the environment as it tumbles. Released at `start`.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GOLD, GOLD_HOT } from '../materials';

interface Props {
  getT: () => number;
  start: number;
  life: number;
  count: number;
  origin: THREE.Vector3 | [number, number, number];
  spread: number;
  color?: string;
}

export function Confetti({ getT, start, life, count, origin, spread, color = GOLD }: Props) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const mat = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(color),
        metalness: 1,
        roughness: 0.22,
        clearcoat: 0.5,
        envMapIntensity: 1.8,
        emissive: new THREE.Color(GOLD_HOT),
        emissiveIntensity: 0.12,
        side: THREE.DoubleSide,
        transparent: true,
      }),
    [color]
  );
  const flakes = useMemo(
    () =>
      Array.from({ length: count }, () => {
        const a = Math.random() * Math.PI * 2;
        const r = Math.pow(Math.random(), 0.6) * spread;
        return {
          x: Math.cos(a) * r,
          y: Math.abs(Math.sin(a)) * r * 0.5 + 0.2,
          z: (Math.random() - 0.5) * 0.8,
          vx: (Math.random() - 0.5) * 1.8,
          vy: 1.6 + Math.random() * 2.4,
          vz: (Math.random() - 0.5) * 0.6,
          rx: Math.random() * Math.PI * 2,
          ry: Math.random() * Math.PI * 2,
          sx: (Math.random() - 0.5) * 8,
          sy: (Math.random() - 0.5) * 8,
          s: 0.6 + Math.random() * 0.8,
          delay: Math.random() * 0.25,
        };
      }),
    [count, spread]
  );
  const base = Array.isArray(origin) ? origin : origin.toArray();
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const t = (getT() - start) / 1000;
    if (t < 0 || t > life / 1000 + 0.3) {
      m.visible = false;
      return;
    }
    m.visible = true;
    const g = -4.2;
    for (let i = 0; i < count; i++) {
      const f = flakes[i];
      const u = Math.max(0, t - f.delay);
      const drag = 1 - Math.min(u * 0.35, 0.7);
      dummy.position.set(base[0] + f.x + f.vx * u * drag, base[1] + f.y + f.vy * u + 0.5 * g * u * u, base[2] + f.z + f.vz * u);
      dummy.rotation.set(f.rx + f.sx * u, f.ry + f.sy * u, 0);
      const fade = u > life / 1000 - 0.5 ? Math.max(0, (life / 1000 - u) / 0.5) : 1;
      dummy.scale.set(0.07 * f.s * fade, 0.035 * f.s * fade, 0.006);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} material={mat} frustumCulled={false} visible={false}>
      <boxGeometry args={[1, 1, 1]} />
    </instancedMesh>
  );
}
