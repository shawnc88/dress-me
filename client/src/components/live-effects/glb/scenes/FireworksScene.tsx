/**
 * sweep — Fireworks (300). No model: three staged GPU particle bursts across
 * the upper half (0 / 350 / 700 ms), gold → ember → magenta with gravity and
 * fading-history trails, finishing with a gold shimmer rain.
 */
import { useEffect } from 'react';
import { useSceneTime } from '../clock';
import { markAssetResolved } from '../manifest';
import { Fireworks, FireworkFlashes } from '../fx/Fireworks';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

export function FireworksScene({ play, vw, vh }: Props) {
  const getT = useSceneTime(play.startedAt);
  const scale = play.poolBoost ? 1.35 : play.combo >= 3 ? 1.2 : 1;
  // Particles by design — recorded so "no model" never reads as "model missing".
  useEffect(() => markAssetResolved('fireworks', 'particles'), []);
  return (
    <>
      <Fireworks getT={getT} scale={scale} vw={vw} vh={vh} />
      <FireworkFlashes getT={getT} vw={vw} vh={vh} />
    </>
  );
}
