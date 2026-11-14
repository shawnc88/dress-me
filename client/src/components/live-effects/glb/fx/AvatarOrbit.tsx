/**
 * Pool fire — up to three contributor portraits orbit the gift for the
 * landing second, as circular sprites with a tinted rim. Textures resolve
 * asynchronously (CORS-safe fallback = initial on ink).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { avatarTexture } from '../textures';
import { envelope, phase } from '../choreography';
import type { PoolContributorLite } from '../stageStore';

interface Props {
  getT: () => number;
  start: number;
  len: number;
  contributors: PoolContributorLite[];
  center: React.RefObject<THREE.Group>;
  radius: number;
  tint: string;
}

export function AvatarOrbit({ getT, start, len, contributors, center, radius, tint }: Props) {
  const [textures, setTextures] = useState<THREE.Texture[]>([]);
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const mats = useMemo(() => contributors.map(() => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, toneMapped: false })), [contributors]);

  useEffect(() => {
    let alive = true;
    Promise.all(contributors.map((c) => avatarTexture(c.avatarUrl, c.displayName || c.username || '?', tint))).then((tex) => {
      if (!alive) return;
      tex.forEach((t, i) => {
        mats[i].map = t;
        mats[i].needsUpdate = true;
      });
      setTextures(tex);
    });
    return () => {
      alive = false;
    };
  }, [contributors, mats, tint]);

  useFrame(() => {
    const g = center.current;
    if (!g) return;
    const t = getT();
    const p = phase(t, start, len);
    const env = envelope(p, 0.2, 0.3);
    const vis = p > 0 && p < 1 && textures.length > 0;
    refs.current.forEach((m, i) => {
      if (!m) return;
      m.visible = vis;
      if (!vis) return;
      const a = (i / contributors.length) * Math.PI * 2 + p * Math.PI * 1.6;
      const r = radius * g.scale.x * (0.6 + 0.4 * env);
      m.position.set(g.position.x + Math.cos(a) * r, g.position.y + Math.sin(a) * r * 0.45 - 0.05 * g.scale.x, g.position.z + 0.6 + Math.sin(a) * 0.2);
      const s = 0.34 * g.scale.x * env;
      m.scale.setScalar(s);
      mats[i].opacity = env;
    });
  });

  return (
    <>
      {contributors.map((c, i) => (
        <mesh key={c.userId || i} ref={(el) => { refs.current[i] = el; }} material={mats[i]} visible={false}>
          <planeGeometry args={[1, 1]} />
        </mesh>
      ))}
    </>
  );
}
