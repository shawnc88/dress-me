/**
 * Entrance flourish — a small crown (Plus, gold) or star (VIP violet, Inner
 * Circle amber) swoops along the gold stage rule trailing motes. 900 ms.
 * Lower priority than any gift; the store queues it behind a takeover.
 */
import { useCallback, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld } from '../anchors';
import { ENTRANCE, clamp01, easeInOutCubic, lerp } from '../choreography';
import { Motes } from '../fx/Motes';
import { FollowGlow } from '../fx/Sprites';
import type { EntrancePlay } from '../stageStore';

interface Props {
  play: EntrancePlay;
  vw: number;
  vh: number;
}

export function EntranceScene({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const group = useRef<THREE.Group>(null);
  const from = useMemo(() => anchorToWorld(ENTRANCE.from, vw, vh), [vw, vh]);
  const to = useMemo(() => anchorToWorld(ENTRANCE.to, vw, vh), [vw, vh]);
  const size = ENTRANCE.scale * (vw / 2.7);
  const modelId = play.kind === 'plus' ? 'crown' : 'outfit';
  const tintOverride = play.kind === 'plus' ? undefined : play.tint;

  const pathAt = useCallback(
    (ms: number, out: THREE.Vector3) => {
      const p = easeInOutCubic(clamp01(ms / ENTRANCE.total));
      out.set(lerp(from.x, to.x, p), lerp(from.y, to.y, p) + Math.sin(p * Math.PI) * ENTRANCE.arc * vh, 0);
      return out;
    },
    [from, to, vh]
  );

  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const t = getT();
    pathAt(t, tmp);
    g.position.copy(tmp);
    const p = clamp01(t / ENTRANCE.total);
    const env = p < 0.12 ? p / 0.12 : p > 0.82 ? (1 - p) / 0.18 : 1;
    g.scale.setScalar(Math.max(size * env, 0.0001));
    g.rotation.set(0.2, p * Math.PI * 4, Math.sin(p * Math.PI * 2) * 0.25);
    g.visible = t >= 0 && t <= ENTRANCE.total;
  });

  return (
    <GiftAsset id={modelId} fallbackTint={play.tint} tintOverride={tintOverride}>
      {(asset) => (
        <>
          <group ref={group} position={from} scale={0.0001}>
            <primitive object={asset.object} />
          </group>
          <FollowGlow target={group} color={play.tint} size={2.2} opacity={0.45} />
          <Motes getT={getT} pathAt={pathAt} count={ENTRANCE.motes} start={40} end={ENTRANCE.total - 160} life={ENTRANCE.moteLife} color={play.tint} size={size * 0.9} />
        </>
      )}
    </GiftAsset>
  );
}
