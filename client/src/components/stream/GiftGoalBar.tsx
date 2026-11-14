import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { getSocket } from '@/utils/socket';
import { haptic } from '@/utils/native';
import { usePlus, openPlusPaywall } from '@/lib/plus';

/**
 * GiftGoalBar — Twitch-Hype-Train-style community goal for the live room.
 * Fills as ANYONE gifts (listens on the shared socket's `gift-received`),
 * levels up through an escalating thread ladder, and celebrates each level.
 * Turns scattered gifting into a shared milestone a small room can rally
 * around — session-scoped by design (everyone sees the same events live).
 *
 * Double Impact: inside a creator's declared hour a Plus member's gift counts
 * twice toward THIS bar and the room leaderboard. Score only — `Gift.threads`,
 * the payout and the wealth level never move, so the bar can never promise a
 * creator money that isn't there.
 */

const LADDER = [50, 150, 400, 1000, 2500, 6000, 15000];

export interface DoubleImpactWindow {
  active: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  label?: string | null;
}

export function GiftGoalBar({
  streamId,
  doubleImpact,
}: {
  streamId: string;
  doubleImpact?: DoubleImpactWindow | null;
}) {
  const [total, setTotal] = useState(0);
  const [celebrating, setCelebrating] = useState(false);
  const levelRef = useRef(0);
  const { plus, plusPurchasable } = usePlus();

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const onGift = (data: any) => {
      if (data?.streamId && data.streamId !== streamId) return;
      const threads = Number(data?.threads) || 0;
      if (threads <= 0) return;
      // Server-stamped. Only 1 or 2 are ever honored — a client can't invent
      // a multiplier by replaying a socket payload with a bigger number.
      const mult = Number(data?.scoreMultiplier) === 2 ? 2 : 1;
      setTotal((t) => t + threads * mult);
    };
    socket.on('gift-received', onGift);
    // Only remove OUR listener — the socket is a shared singleton.
    return () => { socket.off('gift-received', onGift); };
  }, [streamId]);

  const level = LADDER.findIndex(m => total < m);
  const displayLevel = level === -1 ? LADDER.length : level;
  const target = level === -1 ? LADDER[LADDER.length - 1] : LADDER[level];
  const floor = displayLevel === 0 ? 0 : LADDER[displayLevel - 1];
  const pct = level === -1 ? 100 : Math.min(100, Math.round(((total - floor) / (target - floor)) * 100));

  // Level-up celebration
  useEffect(() => {
    if (displayLevel > levelRef.current) {
      levelRef.current = displayLevel;
      if (total > 0) {
        setCelebrating(true);
        // Goal completion is a room-wide win — it ERUPTS, it doesn't chirp.
        haptic('heavy');
        const t = setTimeout(() => setCelebrating(false), 3200);
        return () => clearTimeout(t);
      }
    }
  }, [displayLevel, total]);

  const showDouble = !!doubleImpact?.active;
  // Hooks are all above this line — the bar still has nothing to say until the
  // first gift lands, unless Double Impact is running and worth announcing.
  if (total === 0 && !showDouble) return null;

  return (
    <div className="pointer-events-none">
      <motion.div
        animate={celebrating ? { scale: [1, 1.06, 1] } : {}}
        className="mx-4 rounded-2xl bg-ink-950/60 backdrop-blur-xl border border-white/15 px-3.5 py-2"
      >
        {total > 0 && (
          <>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11px] font-bold text-white flex items-center gap-1.5">
                <span aria-hidden>🎁</span> Room goal · Lv {displayLevel + (level === -1 ? 0 : 1)}
              </span>
              <span className="text-[11px] font-semibold text-amber-300">
                {total.toLocaleString()} / {target.toLocaleString()}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <motion.div
                animate={{ width: `${pct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
                className="h-full rounded-full gradient-celebration"
              />
            </div>
          </>
        )}

        {/* Double Impact — a third row, stated plainly, with the end time */}
        {showDouble && (
          <button
            type="button"
            disabled={plus || !plusPurchasable}
            onClick={() => { if (!plus && plusPurchasable) openPlusPaywall('double_impact'); }}
            className={`pointer-events-auto mt-2 flex w-full items-center gap-2 rounded-xl border border-gold-400/35 bg-gold-400/[0.08] px-2 py-1.5 text-left ${
              plus || !plusPurchasable ? 'cursor-default' : 'min-h-[44px]'
            }`}
          >
            <span className="rounded-md bg-gold-400 px-1.5 py-0.5 text-[11px] font-extrabold leading-none text-ink-950">
              ×2
            </span>
            <span className="flex-1 text-[11px] font-semibold text-gold-200">
              Double Impact · counts double on tonight&apos;s goal
            </span>
            {doubleImpact?.label && (
              <span className="text-[11px] font-semibold text-tertiary">{doubleImpact.label}</span>
            )}
          </button>
        )}
      </motion.div>
      <AnimatePresence>
        {celebrating && (
          <>
            {/* Full-width flash — the whole room feels the level-up land */}
            <motion.div
              key="goal-flash"
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 0.35, 0] }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.1, times: [0, 0.25, 1] }}
              className="fixed inset-0 gradient-celebration pointer-events-none"
              aria-hidden
            />
            <motion.div
              key="goal-pill"
              initial={{ opacity: 0, y: 6, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: [0.8, 1.12, 1] }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.5 }}
              className="mx-4 mt-1.5 text-center"
            >
              <span className="inline-block px-4 py-1.5 rounded-full gradient-celebration text-white text-[13px] font-extrabold shadow-glow-lg">
                🎉 GOAL SMASHED — next level unlocked!
              </span>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
