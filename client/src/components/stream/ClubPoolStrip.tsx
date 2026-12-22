/**
 * ClubPoolStrip: a pool's whole life on one line above the chat.
 *
 * While a pool is open the line says what it is for, how far it is and how
 * long is left, and opens it. When it fires the same line names the club that
 * did it; if it falls short, the line says how much went back.
 *
 * The gift itself is not played here: when a pool fires the server sends an
 * ordinary `gift-received`, so the room shows it like any other gift.
 */
import { useEffect, useState } from 'react';
import { Face } from '@/components/ui/Face';
import { giftWords } from '@/components/room/GiftMoment';
import { getGift } from '@/lib/liveEffects/catalog';
import { currencyAmount } from '@/lib/currency';
import { firstName } from '@/lib/shows';
import { clearPoolMoment, formatPoolClock, poolTimeLeft, usePool } from '@/lib/pools';

const FIRED_MS = 7000;
const REFUND_MS = 5000;

export function ClubPoolStrip({
  streamId,
  creatorName,
  onChip,
}: {
  streamId: string;
  creatorName?: string;
  /** Opens the gift view; the pool sheet follows it on `bwm:club-pool-open`. */
  onChip?: () => void;
}) {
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

  // No pools on this server and nothing has happened: draw nothing at all.
  if (available === false && !fired && !refunded) return null;

  const club = (p: { clubName?: string | null }) =>
    p.clubName || (creatorName ? `${firstName(creatorName)}'s club` : 'The club');

  if (fired) {
    return (
      <div role="status" className="flex min-h-[44px] items-center gap-3">
        <span className="flex -space-x-2" aria-hidden>
          {fired.contributors.slice(0, 3).map((c) => (
            <Face key={c.userId} name={c.displayName || c.username || '?'} src={c.avatarUrl} size={28} />
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate text-chat font-[650] text-primary">{club(fired)} sent {giftWords(fired.giftType, 1)}</span>
      </div>
    );
  }
  if (refunded) {
    const back = refunded.refundedThreads ?? refunded.raised;
    return (
      <p role="status" className="flex min-h-[44px] items-center text-body text-secondary">
        The club gift fell short. {currencyAmount(back)} went back.
      </p>
    );
  }
  if (!pool) return null;
  const label = getGift(pool.giftType).label;
  return (
    <button
      type="button"
      onClick={() => {
        onChip?.();
        // The gift view owns the pool sheet: once it is up, open straight into the pool.
        setTimeout(() => window.dispatchEvent(new CustomEvent('bwm:club-pool-open', { detail: { streamId } })), 60);
      }}
      aria-label={`Club gift: ${label}, ${pool.raised} of ${currencyAmount(pool.target)}, ${Math.round(left / 1000)} seconds left. Chip in.`}
      className="flex min-h-[44px] w-full items-center gap-3 text-left active:opacity-60"
    >
      <span className="min-w-0 flex-1 truncate text-chat text-secondary">
        <span className="font-[650] text-primary">{label} from the club</span>{' '}
        <span className="tabular-nums">{pool.raised.toLocaleString()} of {pool.target.toLocaleString()}</span>
      </span>
      <span className="flex-none text-body tabular-nums text-secondary">{formatPoolClock(left)}</span>
      <span className="flex-none text-body font-[650] text-primary">Chip in</span>
    </button>
  );
}

export default ClubPoolStrip;
