import { GiftAnimationOverlay } from '@/components/ui/GiftAnimationOverlay';
import { EntranceLayer } from './EntranceLayer';
import { MoneyMomentLayer } from './MoneyMomentLayer';
import { HaloTakeoverLayer } from './HaloTakeoverLayer';

/**
 * LiveEffectsEngine — the single mount point for all live-room spectacle.
 *
 * This is the STABLE public interface the stream page depends on. Today it
 * composes:
 *   - GiftAnimationOverlay  → gift effects (existing r3f pipeline, unchanged)
 *   - HaloTakeoverLayer     → the Plus Halo ring crowning the creator frame
 *   - EntranceLayer         → tier-aware "VIP arrived" entrance effects (new)
 *
 * Future increments (hybrid Lottie/GLB renderers, one unified queue, absorbing
 * the heart-tap layer) happen INSIDE here — the stream page keeps rendering
 * `<LiveEffectsEngine streamId={id} />` and never has to change.
 *
 * All layers are decorative overlays (`pointer-events-none`, absolute inset-0)
 * and each subscribes to its own real socket event on the shared stream socket:
 *   gift-received (threads.ts)   ·   viewer:joined (engagement.ts)
 */

interface Props {
  streamId?: string;
}

export function LiveEffectsEngine({ streamId }: Props) {
  return (
    <>
      <GiftAnimationOverlay streamId={streamId} />
      {/* Plus signature: the gold ring that crowns the creator on a Halo */}
      <HaloTakeoverLayer streamId={streamId} />
      <EntranceLayer streamId={streamId} />
      {/* Creator-only: "+$2.38 — Amira sent a Crown" + first-gift/first-dollar */}
      <MoneyMomentLayer streamId={streamId} />
    </>
  );
}

export default LiveEffectsEngine;
