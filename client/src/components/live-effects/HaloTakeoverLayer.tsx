import { motion, AnimatePresence } from 'framer-motion';
import { useStageStore, selectEffectiveCapability, selectReduced } from '@/components/live-effects/glb/stageStore';
import { HALO } from '@/components/live-effects/glb/choreography';

/**
 * HaloTakeoverLayer — the one beat that belongs to Be With Me Plus.
 *
 * The ring itself is now the GLB halo model, grown around the creator's frame
 * centre by the stage (TakeoverScene → HaloTakeover). This layer keeps the
 * Halo's own state (which plays are halos, how long) and adds the thing a
 * mesh cannot: the inner soft light that washes the creator's face while the
 * ring hangs. On the Lottie fallback path the original CSS ring returns, so
 * a Halo never reads as "another gold explosion" on any device.
 *
 * Decorative and inert (`pointer-events-none`). Under reduced motion the
 * light renders at rest and the CSS ring (if shown) does not scale or spin.
 */

interface Props {
  streamId?: string;
}

const HALO_TTL_MS = HALO.grow + HALO.hang + HALO.dissolve;

export function HaloTakeoverLayer(_: Props) {
  const plays = useStageStore((s) => s.plays);
  const lottiePlays = useStageStore((s) => s.lottiePlays);
  const capability = useStageStore(selectEffectiveCapability);
  const reduceMotion = useStageStore(selectReduced);

  const halos = plays.filter((p) => p.gift.id === 'halo');
  const cssRings = capability === 'glb' ? [] : lottiePlays.filter((p) => p.giftId === 'halo');

  return (
    <div className="pointer-events-none absolute inset-0 z-[41] overflow-hidden" aria-hidden>
      {/* inner soft light — the face the ring crowns gets lit */}
      <AnimatePresence>
        {halos.map((h) => (
          <motion.div
            key={h.key}
            className="absolute left-1/2 top-[38%] -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              width: 'min(70vw, 420px)',
              height: 'min(70vw, 420px)',
              background: 'radial-gradient(circle, rgba(255,217,142,0.55) 0%, rgba(245,192,68,0.22) 38%, rgba(245,192,68,0) 70%)',
              filter: 'blur(6px)',
            }}
            initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.6 }}
            animate={h.mode === 'static' ? { opacity: 0.7, scale: 1 } : { opacity: [0, 0.85, 0.75, 0], scale: [0.6, 1, 1.04, 1.1] }}
            exit={{ opacity: 0 }}
            transition={
              h.mode === 'static'
                ? { duration: 0.6 }
                : { duration: HALO_TTL_MS / 1000, times: [0, 0.36, 0.84, 1], ease: [0.2, 0.8, 0.2, 1] }
            }
          />
        ))}
      </AnimatePresence>

      {/* Lottie path: the CSS ring, as before */}
      <AnimatePresence>
        {cssRings.map((t) => (
          <motion.div
            key={`ring-${t.id}`}
            className="absolute left-1/2 top-[38%] -translate-x-1/2 -translate-y-1/2"
            style={{ width: 'min(96vw, 560px)', height: 'min(96vw, 560px)' }}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.2 }}
            animate={
              reduceMotion
                ? { opacity: 1, scale: 1 }
                : { opacity: [0, 1, 1, 0], scale: [0.2, 1, 1.04, 1.1], rotate: [0, 3, 6, 7] }
            }
            exit={{ opacity: 0 }}
            transition={
              reduceMotion
                ? { duration: 0.2 }
                : { duration: HALO_TTL_MS / 1000, times: [0, 0.36, 0.84, 1], ease: [0.2, 0.8, 0.2, 1] }
            }
          >
            <div
              className="absolute left-0 top-1/2 h-[46%] w-full -translate-y-1/2 rounded-[50%]"
              style={{
                border: '10px solid rgba(245,192,68,0.92)',
                boxShadow: '0 0 40px rgba(245,192,68,0.55), inset 0 0 28px rgba(255,217,142,0.45)',
              }}
            />
            <div
              className="absolute left-0 top-1/2 h-[46%] w-full -translate-y-1/2 rounded-[50%]"
              style={{ border: '2px solid rgba(255,217,142,0.85)' }}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export default HaloTakeoverLayer;
