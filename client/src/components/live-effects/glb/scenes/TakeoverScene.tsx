/**
 * takeover — Crown (500), Halo (750), Diamond (1000, + pin).
 *
 * Crown / Diamond: the model drops from above with a bounce and settles
 * centre at 0.45 screen width, slow yaw; on landing a radial gold shockwave,
 * a shutter of light sweeps the model, 120 gold flakes release, and the crown
 * glints at three fixed jewel points. 2.5 s then a 400 ms dissolve.
 *
 * Halo: the ring grows out of the creator's frame centre until it frames the
 * video, hangs turning slowly with an inner soft light, then dissolves.
 *
 * The room dim, camera dolly, bloom and the bass thump live in the stage /
 * overlay / giftSounds — this file only moves things.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GiftAsset } from '../useGiftModel';
import { useSceneTime } from '../clock';
import { anchorToWorld, scaleForWidth } from '../anchors';
import { HALO, TAKEOVER, bounceIn, clamp01, easeInCubic, easeOutCubic, lerp, phase, springOvershoot } from '../choreography';
import { Confetti } from '../fx/Confetti';
import { AvatarOrbit } from '../fx/AvatarOrbit';
import { Flash, FollowGlow, Glints, LightShutter, Shockwave } from '../fx/Sprites';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

const CROWN_GLINTS = [new THREE.Vector3(0, 0.46, 0.2), new THREE.Vector3(-0.42, 0.3, 0.25), new THREE.Vector3(0.4, 0.28, 0.3)];
const DIAMOND_GLINTS = [new THREE.Vector3(0, 0.5, 0.1), new THREE.Vector3(-0.3, 0.1, 0.4), new THREE.Vector3(0.25, -0.2, 0.42)];

function DropTakeover({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const group = useRef<THREE.Group>(null);
  const key = useRef<THREE.PointLight>(null);
  const from = useMemo(() => anchorToWorld(TAKEOVER.dropFrom, vw, vh), [vw, vh]);
  const at = useMemo(() => anchorToWorld(TAKEOVER.at, vw, vh), [vw, vh]);
  const size = scaleForWidth(TAKEOVER.widthFraction, vw) * (play.poolBoost ? 1.12 : 1);
  const isDiamond = play.gift.id === 'diamond';
  const glintColor = isDiamond ? '#DFFBFF' : '#FFF4D6';

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const t = getT();
    const drop = bounceIn(phase(t, 0, TAKEOVER.drop));
    const out = 1 - easeInCubic(phase(t, TAKEOVER.total - TAKEOVER.dissolve, TAKEOVER.dissolve));
    g.position.set(lerp(from.x, at.x, drop), lerp(from.y, at.y, drop) + (1 - out) * 0.5, 0);
    // Squash on impact, then settle.
    const impact = phase(t, TAKEOVER.drop - 60, 220);
    const squash = impact > 0 && impact < 1 ? Math.sin(impact * Math.PI) * 0.08 : 0;
    const s = size * out * (0.92 + 0.08 * easeOutCubic(phase(t, 0, TAKEOVER.drop)));
    g.scale.set(s * (1 + squash), s * (1 - squash), s * (1 + squash));
    g.visible = s > 0.001;
    const sec = t / 1000;
    g.rotation.y = sec * TAKEOVER.yawPerSecond + 0.3;
    g.rotation.x = -0.18 + Math.sin(sec * 1.3) * 0.06 + (isDiamond ? 0.35 : 0);
    g.rotation.z = Math.sin(sec * 0.9) * 0.03;
    if (key.current) {
      const flash = Math.sin(clamp01((t - TAKEOVER.drop) / 320) * Math.PI);
      key.current.intensity = 2.2 * out + (flash > 0 ? flash * 14 : 0);
    }
  });

  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => (
        <>
          <group ref={group} position={from} scale={0.0001}>
            <primitive object={asset.object} />
          </group>
          <FollowGlow target={group} color={asset.tint} size={2.6} opacity={isDiamond ? 0.42 : 0.34} offsetZ={-0.6} />
          <pointLight ref={key} position={[at.x + 0.6, at.y + 1.1, 1.6]} color={isDiamond ? '#BFFBF5' : '#FFE0A6'} intensity={0} distance={7} decay={2} />
          <Flash getT={getT} start={TAKEOVER.drop - 40} len={320} position={[at.x, at.y, 0.2]} color={asset.tint} size={size * 2.6} />
          <Shockwave getT={getT} start={TAKEOVER.drop} len={TAKEOVER.shockwave} position={[at.x, at.y - size * 0.35, -0.1]} color="#F5C044" radius={vw * 1.3} />
          <LightShutter getT={getT} start={TAKEOVER.drop + 60} len={TAKEOVER.shutter} position={[at.x, at.y, 0]} width={size * 1.1} height={size * 1.2} />
          <Glints getT={getT} times={TAKEOVER.glints} points={isDiamond ? DIAMOND_GLINTS : CROWN_GLINTS} color={glintColor} parent={group} size={size * 0.42} />
          <Confetti getT={getT} start={TAKEOVER.drop} life={TAKEOVER.confettiLife} count={TAKEOVER.confetti} origin={[at.x, at.y - size * 0.2, 0.3]} spread={size * 0.8} />
          {play.pool && play.pool.contributors.length > 0 && (
            <AvatarOrbit getT={getT} start={TAKEOVER.orbit.start} len={TAKEOVER.orbit.len} contributors={play.pool.contributors} center={group} radius={TAKEOVER.orbit.radius} tint={asset.tint} />
          )}
        </>
      )}
    </GiftAsset>
  );
}

function HaloTakeover({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const group = useRef<THREE.Group>(null);
  const inner = useRef<THREE.PointLight>(null);
  const center = useMemo(() => anchorToWorld(HALO.center, vw, vh), [vw, vh]);
  const size = scaleForWidth(HALO.widthFraction, vw);

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const t = getT();
    const grow = springOvershoot(phase(t, 0, HALO.grow), 0.5, 11);
    const out = 1 - easeInCubic(phase(t, HALO.grow + HALO.hang, HALO.dissolve));
    const s = size * Math.max(grow, 0) * out;
    g.visible = s > 0.001;
    g.scale.setScalar(Math.max(s, 0.0001));
    g.position.set(center.x, center.y + (1 - out) * 0.3, 0);
    const sec = t / 1000;
    // Faces the camera (the authored ring lies in XY); a soft tilt + slow spin about its own axis.
    g.rotation.set(HALO.ringTiltRad + Math.sin(sec * 0.8) * 0.05, Math.sin(sec * 0.6) * 0.12, sec * 0.3);
    if (inner.current) inner.current.intensity = 6 * easeOutCubic(phase(t, 0, HALO.grow)) * out;
  });

  return (
    <GiftAsset id="halo" fallbackTint={play.gift.color}>
      {(asset) => (
        <>
          <group ref={group} position={center} scale={0.0001}>
            <primitive object={asset.object} />
          </group>
          {/* inner soft light — the ring lights the face it crowns */}
          <FollowGlow target={group} color="#FFD98E" size={0.95} opacity={0.5} offsetZ={-0.5} />
          {/* the asset lane's halo key: from (0.2, 0.28, 1.0) so the open ring reads */}
          <directionalLight position={[HALO.lightFrom[0] * 4, HALO.lightFrom[1] * 4, HALO.lightFrom[2] * 4]} intensity={1.4} color="#FFE9C2" />
          <pointLight ref={inner} position={[center.x, center.y + 0.2, 1.4]} color="#FFD98E" intensity={0} distance={6} decay={2} />
          <Flash getT={getT} start={HALO.grow - 120} len={360} position={[center.x, center.y, 0.3]} color="#F5C044" size={size * 0.9} />
          <Shockwave getT={getT} start={HALO.grow - 80} len={HALO.shockwave} position={[center.x, center.y, -0.1]} color="#F5C044" radius={vw * 1.5} />
          <Confetti getT={getT} start={HALO.grow} life={1800} count={64} origin={[center.x, center.y + size * 0.12, 0.3]} spread={size * 0.45} color="#FFD98E" />
          {play.pool && play.pool.contributors.length > 0 && (
            <AvatarOrbit getT={getT} start={HALO.grow} len={HALO.hang} contributors={play.pool.contributors} center={group} radius={0.42} tint="#F5C044" />
          )}
        </>
      )}
    </GiftAsset>
  );
}

export function TakeoverScene(props: Props) {
  return props.play.gift.id === 'halo' ? <HaloTakeover {...props} /> : <DropTakeover {...props} />;
}
