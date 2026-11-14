/**
 * Additive sprite primitives — flashes, glints, shockwaves, the light shutter.
 * All planes in the z≈0 plane (the camera only dollies and tilts, never
 * orbits, so no billboard math is needed). Each owns its timing from `getT`.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { glowTexture, ringTexture, sparkleTexture, beamTexture } from '../textures';
import { additiveSprite } from '../materials';
import { clamp01, easeOutCubic, easeOutExpo, phase } from '../choreography';

interface TimedProps {
  getT: () => number;
  start: number;
  len: number;
}

/** Soft light flash that expands and fades. */
export function Flash({ getT, start, len, position, color, size = 1.2 }: TimedProps & { position: THREE.Vector3 | [number, number, number]; color: string; size?: number }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(() => additiveSprite(glowTexture(), color, 0), [color]);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const p = phase(getT(), start, len);
    const vis = p > 0 && p < 1;
    m.visible = vis;
    if (!vis) return;
    m.scale.setScalar(size * (0.4 + easeOutCubic(p) * 1.4));
    mat.opacity = (1 - p) * 0.95;
  });
  return (
    <mesh ref={ref} position={position as [number, number, number]} material={mat} visible={false}>
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}

/** Radial gold shockwave ring on landing. */
export function Shockwave({ getT, start, len, position, color, radius = 2.2 }: TimedProps & { position: THREE.Vector3 | [number, number, number]; color: string; radius?: number }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(() => additiveSprite(ringTexture(), color, 0), [color]);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const p = phase(getT(), start, len);
    const vis = p > 0 && p < 1;
    m.visible = vis;
    if (!vis) return;
    const e = easeOutExpo(p);
    m.scale.set(radius * (0.15 + e), radius * (0.15 + e) * 0.62, 1);
    mat.opacity = (1 - p) * (1 - p) * 0.9;
  });
  return (
    <mesh ref={ref} position={position as [number, number, number]} material={mat} visible={false}>
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}

/** A beam of light that sweeps across the model — the jeweller's lamp pass. */
export function LightShutter({ getT, start, len, position, width, height, color = '#FFF4D6' }: TimedProps & { position: THREE.Vector3 | [number, number, number]; width: number; height: number; color?: string }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(() => additiveSprite(beamTexture(), color, 0), [color]);
  const base = useMemo(() => new THREE.Vector3(...(Array.isArray(position) ? position : position.toArray())), [position]);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const p = phase(getT(), start, len);
    const vis = p > 0 && p < 1;
    m.visible = vis;
    if (!vis) return;
    m.position.set(base.x + (p - 0.5) * width * 1.4, base.y, base.z + 0.35);
    m.rotation.z = -0.35;
    m.scale.set(width * 0.5, height * 1.5, 1);
    mat.opacity = Math.sin(p * Math.PI) * 0.75;
  });
  return (
    <mesh ref={ref} material={mat} visible={false}>
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}

/** Sparkle ring — 24 four-point glints expanding from a point and fading. */
export function SparkleRing({ getT, start, len, position, color, count = 24, radius = 1.3 }: TimedProps & { position: THREE.Vector3 | [number, number, number]; color: string; count?: number; radius?: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useMemo(() => additiveSprite(sparkleTexture(), color, 0), [color]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const seeds = useMemo(() => Array.from({ length: count }, (_, i) => ({ a: (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.25, r: 0.7 + Math.random() * 0.5, s: 0.5 + Math.random() * 0.9, spin: Math.random() * Math.PI })), [count]);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const p = phase(getT(), start, len);
    const vis = p > 0 && p < 1;
    m.visible = vis;
    if (!vis) return;
    const e = easeOutCubic(p);
    const base = Array.isArray(position) ? position : position.toArray();
    for (let i = 0; i < count; i++) {
      const s = seeds[i];
      dummy.position.set(base[0] + Math.cos(s.a) * s.r * radius * e, base[1] + Math.sin(s.a) * s.r * radius * e * 0.8, base[2] + 0.2);
      const size = s.s * 0.3 * (1 - p * 0.6);
      dummy.scale.setScalar(size);
      dummy.rotation.z = s.spin + p * 2;
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    mat.opacity = Math.sin(clamp01(p) * Math.PI) * 1.0;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} material={mat} visible={false} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
    </instancedMesh>
  );
}

/** Jewel glints — short sparkle flashes at fixed local points, staggered. */
export function Glints({ getT, times, points, color, parent, size = 0.4 }: { getT: () => number; times: readonly number[]; points: THREE.Vector3[]; color: string; parent: React.RefObject<THREE.Group>; size?: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useMemo(() => additiveSprite(sparkleTexture(), color, 1), [color]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const m = ref.current;
    const g = parent.current;
    if (!m || !g) return;
    const t = getT();
    let any = false;
    for (let i = 0; i < points.length; i++) {
      const p = phase(t, times[i % times.length], 320);
      const alive = p > 0 && p < 1;
      tmp.copy(points[i]);
      g.localToWorld(tmp);
      dummy.position.copy(tmp);
      dummy.position.z += 0.3;
      const s = alive ? size * Math.sin(p * Math.PI) : 0;
      dummy.scale.setScalar(s);
      dummy.rotation.z = p * 1.2;
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      any = any || alive;
    }
    m.visible = any;
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, points.length]} material={mat} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
    </instancedMesh>
  );
}

/** Soft glow halo that follows a target group (behind it). */
export function FollowGlow({ target, color, size, opacity = 0.6, offsetZ = -0.4 }: { target: React.RefObject<THREE.Group>; color: string; size: number; opacity?: number; offsetZ?: number }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(() => additiveSprite(glowTexture(), color, opacity), [color, opacity]);
  useFrame(() => {
    const m = ref.current;
    const g = target.current;
    if (!m || !g) return;
    m.visible = g.visible;
    m.position.set(g.position.x, g.position.y, g.position.z + offsetZ);
    const s = Math.max(g.scale.x, 0.001) * size;
    m.scale.setScalar(s);
  });
  return (
    <mesh ref={ref} material={mat}>
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}
