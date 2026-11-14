/**
 * prefers-reduced-motion — one resting frame: the model centred, lit, still.
 * The 600 ms fade happens on the stage container (CSS), the 2D callout
 * carries the sender.
 */
import { useMemo } from 'react';
import { GiftAsset } from '../useGiftModel';
import { anchorToWorld, scaleForWidth } from '../anchors';
import { STATIC } from '../choreography';
import type { GiftPlay } from '../stageStore';

interface Props {
  play: GiftPlay;
  vw: number;
  vh: number;
}

export function StaticScene({ play, vw, vh }: Props) {
  const at = useMemo(() => anchorToWorld(STATIC.at, vw, vh), [vw, vh]);
  const size = scaleForWidth(0.42, vw);
  if (play.gift.id === 'fireworks') return null;
  return (
    <GiftAsset id={play.gift.id} fallbackTint={play.gift.color}>
      {(asset) => (
        <group position={at} scale={size} rotation={[-0.2, 0.5, 0]}>
          <primitive object={asset.object} />
        </group>
      )}
    </GiftAsset>
  );
}
