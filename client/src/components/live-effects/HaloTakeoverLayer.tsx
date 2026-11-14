import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { connectSocket, getSocket } from '@/utils/socket';

/**
 * HaloTakeoverLayer — the one beat that belongs to Be With Me Plus.
 *
 * A Halo is already a `takeover` in the catalog, so the room dim, the heavy
 * haptic and the Lottie burst come from the existing GiftAnimationOverlay
 * pipeline unchanged. This layer adds the single thing that makes a Halo read
 * as a Halo and not as another gold explosion: a ring that grows out of the
 * creator's face until it frames the whole video, hangs there turning slowly,
 * then dissolves.
 *
 * Decorative and inert (`pointer-events-none`). Under reduced motion the ring
 * renders at full size with no scale, spin or dissolve animation.
 */

interface Props {
  streamId?: string;
}

interface Takeover {
  id: number;
  sender: string;
}

/** 900ms grow · 1200ms hang · 400ms dissolve (Plus doc §1.3). */
const HALO_TTL_MS = 2500;

export function HaloTakeoverLayer({ streamId }: Props) {
  const [takeovers, setTakeovers] = useState<Takeover[]>([]);
  const reduceMotion = useReducedMotion();
  const counter = useRef(0);

  useEffect(() => {
    if (!streamId) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;

    const socket = getSocket() ?? connectSocket(token);

    const onGift = (data: any) => {
      if (!data || data.giftType !== 'halo') return;
      if (data.streamId && data.streamId !== streamId) return;
      const t: Takeover = { id: ++counter.current, sender: data.sender || 'Someone' };
      setTakeovers((prev) => [...prev.slice(-1), t]);
      setTimeout(() => setTakeovers((prev) => prev.filter((x) => x.id !== t.id)), HALO_TTL_MS);
    };

    socket.on('gift-received', onGift);
    return () => { socket.off('gift-received', onGift); };
  }, [streamId]);

  return (
    <div className="pointer-events-none absolute inset-0 z-[44] overflow-hidden" aria-hidden>
      <AnimatePresence>
        {takeovers.map((t) => (
          <motion.div
            key={t.id}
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
            {/* the ring itself — a squashed gold ellipse, crowning the frame */}
            <div
              className="absolute left-0 top-1/2 h-[46%] w-full -translate-y-1/2 rounded-[50%]"
              style={{
                border: '10px solid rgba(245,192,68,0.92)',
                boxShadow:
                  '0 0 40px rgba(245,192,68,0.55), inset 0 0 28px rgba(255,217,142,0.45)',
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
