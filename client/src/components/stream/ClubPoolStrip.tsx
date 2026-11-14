/**
 * ClubPoolStrip — one slot in the room that carries a pool's whole life.
 *
 * While a pool is open it's a tappable strip ("⚡ Club pool · Crown 310/500 ·
 * 0:42 · Chip in"). The moment it fires the same slot becomes the banner that
 * names the fans who did it; if it falls short, the same slot says so and how
 * much went back. One slot, never two things at once, and nothing of the room
 * is covered when there's no pool.
 *
 * The gift itself is NOT played here: the server emits an ordinary
 * `gift-received` when a pool fires, so the existing LiveEffectsEngine /
 * GiftAnimationOverlay plays the Crown exactly as if one fan had sent it.
 */
import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Zap } from 'lucide-react';
import { Portrait } from '@/components/gift/primitives';
import { getGift } from '@/lib/liveEffects/catalog';
import { clearPoolMoment, formatPoolClock, poolTimeLeft, usePool } from '@/lib/pools';

const FIRED_MS = 7000;
const REFUND_MS = 5000;

function firstName(name?: string | null): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

export function ClubPoolStrip({
  streamId,
  creatorName,
  onChip,
}: {
  streamId: string;
  creatorName?: string;
  /** Opens the gift sheet; the pool sheet follows it on `bwm:club-pool-open`. */
  onChip?: () => void;
}) {
  const reduce = useReducedMotion();
  const { pool, available, fired, refunded } = usePool(streamId);
  const [left, setLeft] = useState(() => poolTimeLeft(pool));

  useEffect(() => {
    if (!pool) return;
    setLeft(poolTimeLeft(pool));
    const t = setInterval(() => setLeft(poolTimeLeft(pool)), 500);
    return () => clearInterval(t);
  }, [pool]);

  // A fired/refunded moment belongs to the visit it happened in.
  useEffect(() => {
    clearPoolMoment(streamId, 'fired');
    clearPoolMoment(streamId, 'refunded');
  }, [streamId]);

  useEffect(() => {
    if (!fired) return;
    const t = setTimeout(() => clearPoolMoment(streamId, 'fired'), FIRED_MS);
    return () => clearTimeout(t);
  }, [fired, streamId]);

  useEffect(() => {
    if (!refunded) return;
    const t = setTimeout(() => clearPoolMoment(streamId, 'refunded'), REFUND_MS);
    return () => clearTimeout(t);
  }, [refunded, streamId]);

  // Pools aren't on this server (404) and nothing has happened — render nothing
  // at all rather than an empty rail.
  if (available === false && !fired && !refunded) return null;

  const clubLabel = (p: { clubName?: string | null } | null) =>
    p?.clubName || (creatorName ? `${firstName(creatorName)}'s club` : 'The club');

  return (
    <div
      className="pointer-events-none absolute left-0 right-0 z-30 flex justify-center px-4"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 116px)' }}
    >
      <AnimatePresence mode="wait">
        {fired ? (
          /* ─── It landed ─── */
          <motion.div
            key={`fired-${fired.id}`}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0 }}
            role="status"
            className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-gold-400/50 bg-ink-950/85 px-3 py-2 backdrop-blur-xl"
            style={{ boxShadow: '0 0 28px rgba(245,192,68,0.3)' }}
          >
            <span className="flex -space-x-2" aria-hidden>
              {fired.contributors.slice(0, 3).map((c) => (
                <Portrait key={c.userId} src={c.avatarUrl} size={24} accent="#F5C044" ring />
              ))}
            </span>
            {fired.contributors.length > 3 && (
              <b className="text-[11px] font-extrabold tabular-nums text-gold-300">
                +{fired.contributors.length - 3}
              </b>
            )}
            <span className="truncate text-[13px] font-bold text-white">
              {clubLabel(fired)} sent a {getGift(fired.giftType).label}
            </span>
          </motion.div>
        ) : refunded ? (
          /* ─── It fell short — no names, no shame ─── */
          <motion.div
            key={`refunded-${refunded.id}`}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            role="status"
            className="pointer-events-auto rounded-full border border-white/12 bg-ink-950/85 px-3.5 py-2 text-[12px] font-semibold text-secondary backdrop-blur-xl"
          >
            Pool fell short — {(refunded.refundedThreads ?? refunded.raised).toLocaleString()} refunded to{' '}
            {refunded.contributorCount ?? refunded.contributors.length}{' '}
            {(refunded.contributorCount ?? refunded.contributors.length) === 1 ? 'fan' : 'fans'}
          </motion.div>
        ) : pool ? (
          /* ─── It's running ─── */
          <motion.button
            key={`open-${pool.id}`}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            onClick={() => {
              onChip?.();
              // The gift sheet owns the pool sheet; tell it to open straight
              // into the ring instead of the gift grid.
              window.dispatchEvent(new CustomEvent('bwm:club-pool-open', { detail: { streamId } }));
            }}
            aria-label={`Club pool for a ${getGift(pool.giftType).label}, ${pool.raised} of ${pool.target} threads, ${Math.round(
              left / 1000,
            )} seconds left — chip in`}
            className="pointer-events-auto flex min-h-[44px] max-w-full items-center gap-2 rounded-full border border-gold-400/45 bg-ink-950/80 px-3 backdrop-blur-xl"
            style={{ boxShadow: '0 0 20px rgba(245,192,68,0.2)' }}
          >
            <Zap className="h-3.5 w-3.5 shrink-0 text-gold-300" aria-hidden />
            <span className="text-[12px] font-bold text-white">Club pool</span>
            <span className="text-white/30" aria-hidden>·</span>
            <span className="text-[12px] font-semibold text-secondary">{getGift(pool.giftType).label}</span>
            <span className="text-[12px] font-extrabold tabular-nums text-gold-300">
              {pool.raised.toLocaleString()}/{pool.target.toLocaleString()}
            </span>
            <span className="text-white/30" aria-hidden>·</span>
            <span className="text-[12px] font-extrabold tabular-nums text-brand-400">{formatPoolClock(left)}</span>
            <span className="ml-0.5 rounded-full bg-gold-400/15 px-2 py-0.5 text-[11px] font-extrabold text-gold-200">
              Chip in
            </span>
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export default ClubPoolStrip;
