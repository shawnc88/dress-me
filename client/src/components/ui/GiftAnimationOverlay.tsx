import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { connectSocket, getSocket } from '@/utils/socket';
import { getGift } from '@/lib/liveEffects/catalog';
import { GiftHud } from '@/components/3d/GiftHud';
import {
  useStageStore,
  playGiftLocally,
  selectEffectiveCapability,
  selectReduced,
  selectStageActive,
  type GiftPayload,
} from '@/components/live-effects/glb/stageStore';
import { isTakeover } from '@/components/live-effects/glb/choreography';
import { loadManifest } from '@/components/live-effects/glb/manifest';

/**
 * GiftAnimationOverlay — gift spectacle over the live video.
 *
 * ONE socket subscription (`gift-received`) feeds the stage store via
 * `playGiftLocally`, which is the same call the Effects Lab makes. The store
 * decides the renderer (GLB stage / Lottie fallback / reduced-motion still),
 * the rung, combos, quantity rain, pool boost, haptics and the diamond pin.
 * This file owns the HTML: the room dim, the pinned banner (with the slot the
 * 3D mini diamond is anchored to), the sender callouts per rung, and GiftHud.
 *
 * Layering (all pointer-events-none, inside the stream frame):
 *   z-40  dim · callouts · pin banner        (this file)
 *   z-41  Halo inner light                   (HaloTakeoverLayer)
 *   z-42  Lottie fallback                    (LottieEffectsLayer)
 *   z-43  GLB stage canvas                   (GlbGiftStage)
 *   z-45  entrance pills                     (EntranceLayer)
 *   z-60  GiftHud sender + combo
 */

// three.js and the scenes download only when the first GLB gift plays.
const GlbGiftStage = lazy(() => import('@/components/live-effects/glb/GlbGiftStage'));
const LottieEffectsLayer = lazy(() =>
  import('@/components/live-effects/LottieEffectsLayer').then((m) => ({ default: m.LottieEffectsLayer }))
);

interface Props {
  streamId?: string;
}

export function GiftAnimationOverlay({ streamId }: Props) {
  const callouts = useStageStore((s) => s.callouts);
  const lottiePlays = useStageStore((s) => s.lottiePlays);
  const removeLottie = useStageStore((s) => s.removeLottie);
  const pin = useStageStore((s) => s.pin);
  const setPinAnchor = useStageStore((s) => s.setPinAnchor);
  const latestSender = useStageStore((s) => s.latestSender);
  const latestCombo = useStageStore((s) => s.latestCombo);
  const stageActive = useStageStore(selectStageActive);
  const capability = useStageStore(selectEffectiveCapability);
  const reduced = useStageStore(selectReduced);
  const rootRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLSpanElement>(null);

  // Manifest once per session — decides model/thumb URLs for the whole stage.
  useEffect(() => {
    void loadManifest();
  }, []);

  useEffect(() => {
    if (!streamId) return;
    // Reuse the shared authenticated stream socket (useStreamSocket owns the
    // connection + join-stream); here we only subscribe to gift broadcasts.
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) return;
    const socket = getSocket() ?? connectSocket(token);

    const onGift = (data: GiftPayload) => {
      // The shared socket can linger in a previous room; ignore gifts that
      // belong to a different stream so effects don't leak across rooms.
      if (data.streamId && data.streamId !== streamId) return;
      // Everything else — rung, haptic, sound, combo, rain, pin, renderer — is
      // the store's call, so the Effects Lab plays an identical beat.
      playGiftLocally(data);
    };

    socket.on('gift-received', onGift);
    return () => {
      socket.off('gift-received', onGift);
    };
  }, [streamId]);

  // The pin banner animates in; measure its diamond slot once it has settled
  // so the 3D mini diamond sits exactly in it (viewport fractions of this frame).
  useLayoutEffect(() => {
    if (!pin) {
      setPinAnchor(null);
      return;
    }
    const measure = () => {
      const slot = slotRef.current;
      const root = rootRef.current;
      if (!slot || !root) return;
      const r = slot.getBoundingClientRect();
      const R = root.getBoundingClientRect();
      if (!R.width || !R.height) return;
      setPinAnchor({
        fx: (r.left + r.width / 2 - R.left) / R.width,
        fy: (r.top + r.height / 2 - R.top) / R.height,
        sizeFrac: r.width / R.width,
      });
    };
    const t = setTimeout(measure, 380);
    window.addEventListener('resize', measure);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', measure);
    };
  }, [pin, setPinAnchor]);

  const takeoverOn = callouts.some((c) => isTakeover(c.rung));
  // The stage draws the diamond in the slot; otherwise the emoji keeps the banner honest.
  const slotShowsEmoji = capability !== 'glb' || reduced;

  return (
    <>
      {/* ─── 3D stage — mounts its Canvas only while something plays ─── */}
      {stageActive && (
        <Suspense fallback={null}>
          <GlbGiftStage />
        </Suspense>
      )}

      {/* ─── Lottie fallback (no WebGL / low memory / context lost) ─── */}
      {lottiePlays.length > 0 && (
        <Suspense fallback={null}>
          <LottieEffectsLayer plays={lottiePlays} onDone={removeLottie} />
        </Suspense>
      )}

      {/* ─── Sender + combo HUD (top-left, outside the canvas) ─── */}
      <GiftHud sender={latestSender} combo={latestCombo} />

      {/* ─── 2D layer: dim, pin, callouts ─── */}
      <div ref={rootRef} className="absolute inset-0 pointer-events-none z-40 overflow-hidden">
        {/* Room dim — a takeover OWNS the room for a beat. Peaks need valleys. */}
        <AnimatePresence>
          {takeoverOn && !reduced && (
            <motion.div
              key="gift-dim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.6 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35 }}
              className="absolute inset-0 bg-black"
            />
          )}
        </AnimatePresence>

        {/* Diamond pin — 10 s of top-of-room status, the mini diamond turning in its slot */}
        <AnimatePresence>
          {pin && (
            <motion.div
              key={`pin-${pin.key}`}
              initial={{ opacity: 0, y: -24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -24 }}
              transition={{ type: 'spring', stiffness: 260, damping: 26 }}
              className="absolute top-24 left-1/2 -translate-x-1/2"
            >
              <div className="flex items-center gap-2.5 rounded-full bg-ink-950/80 backdrop-blur-xl border border-accent-cyan/50 shadow-glow-cyan pl-2 pr-4 py-1.5">
                <span ref={slotRef} className="inline-flex h-8 w-8 items-center justify-center" aria-hidden>
                  {slotShowsEmoji ? <span className="text-lg leading-none">{getGift(pin.giftId).emoji}</span> : null}
                </span>
                <span className="text-white text-[13px] font-bold">{pin.senderName}</span>
                <span className="text-accent-cyan text-[11px] font-bold uppercase tracking-[0.14em]">{pin.label}</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {callouts.map((c) => {
            const qty = c.quantity > 1 ? ` ×${c.quantity}` : '';
            const poolLine = c.pool ? `${c.pool.clubName || 'The club'} · ${c.pool.fans} fans` : null;

            if (isTakeover(c.rung)) {
              // The model owns the centre; the card sits in the lower third.
              return (
                <motion.div
                  key={c.key}
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  transition={{ delay: 0.55, type: 'spring', stiffness: 220, damping: 24 }}
                  className="absolute inset-x-0 bottom-[22%] flex justify-center"
                >
                  <div className="text-center rounded-2xl bg-ink-950/60 backdrop-blur-md border border-gold-400/25 px-6 py-3">
                    <p className="font-display font-extrabold tracking-tight text-[22px] leading-none text-gold-300">{c.senderName}</p>
                    <p className="mt-1 text-white/85 text-[12px] font-semibold">
                      sent {c.gift.label}
                      {qty} · {c.threads.toLocaleString()} threads
                    </p>
                    {poolLine && <p className="mt-0.5 text-gold-200/80 text-[11px] font-bold uppercase tracking-[0.14em]">{poolLine}</p>}
                  </div>
                </motion.div>
              );
            }

            if (c.rung === 'sweep') {
              // The lamp / fireworks own the upper half; the sender pill rides below them.
              return (
                <motion.div
                  key={c.key}
                  initial={{ opacity: 0, x: '-60%' }}
                  animate={{ opacity: [0, 1, 1, 0], x: ['-60%', '0%', '4%', '70%'] }}
                  transition={{ duration: 1.6, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute top-[56%] left-0 right-0 flex justify-center"
                >
                  <div className="flex items-center gap-3 rounded-full bg-ink-950/70 backdrop-blur-xl border border-white/20 shadow-glow px-5 py-2.5">
                    <span className="text-2xl" aria-hidden>{c.gift.emoji}</span>
                    <div>
                      <p className="text-white font-extrabold tracking-tight text-[15px] leading-tight">{c.senderName}</p>
                      <p className="text-primary text-[12px] font-semibold">
                        sent {c.gift.label}
                        {qty}
                      </p>
                    </div>
                  </div>
                </motion.div>
              );
            }

            // float / burst — the sender chip rises on the left while the model plays bottom-right.
            return (
              <motion.div
                key={c.key}
                initial={{ opacity: 0, x: 20, y: '70%' }}
                animate={{ opacity: [0, 1, 1, 0], x: 20, y: ['70%', '60%', '50%', '40%'] }}
                transition={{ duration: 2.6, ease: 'easeOut' }}
                className="absolute left-4"
              >
                <div className="bg-black/40 backdrop-blur-sm rounded-full pl-2 pr-4 py-1.5 flex items-center gap-2">
                  <span className="text-2xl">{c.gift.emoji}</span>
                  <div>
                    <p className="text-white text-xs font-bold">{c.senderName}</p>
                    <p className="text-secondary text-[11px]">
                      sent {c.gift.label}
                      {qty}
                    </p>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </>
  );
}
