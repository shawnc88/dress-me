import { useEffect, useRef, useState } from 'react';
import { currencyAmount } from '@/lib/currency';
import { connectSocket, getSocket } from '@/utils/socket';
import { haptic } from '@/utils/native';
import { usePlus, openPlusPaywall } from '@/lib/plus';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const LADDER = [50, 150, 400, 1000, 2500, 6000, 15000];

export interface DoubleImpactWindow {
  active: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  label?: string | null;
}

/**
 * The room's shared gift goal, one line above the chat. Starts from what this
 * show has really been sent, then follows each gift as it lands.
 *
 * Double Impact: inside a creator's declared hour a Plus member's gift counts
 * twice toward THIS line and the room leaderboard. Score only: what the
 * creator is paid never moves, so the line never promises money.
 */
export function GiftGoalBar({ streamId, doubleImpact }: { streamId: string; doubleImpact?: DoubleImpactWindow | null }) {
  const [total, setTotal] = useState(0);
  const [reached, setReached] = useState<number | null>(null);
  const level = useRef<number | null>(null);
  const { plus, plusPurchasable } = usePlus();

  useEffect(() => {
    let alive = true;
    let since = 0; // gifts that land while the first read is on its way
    fetch(`${API_URL}/api/viral/leaderboard/${streamId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !Array.isArray(d?.leaderboard)) return;
        const sum = d.leaderboard.reduce((n: number, l: any) => n + (Number(l.score ?? l.totalThreads) || 0), 0);
        setTotal(Math.max(sum, since));
      })
      .catch(() => {});

    const token = localStorage.getItem('token');
    const socket = token ? getSocket() ?? connectSocket(token) : null;
    const onGift = (data: any) => {
      if (data?.streamId && data.streamId !== streamId) return;
      const threads = Number(data?.threads) || 0;
      if (threads <= 0) return;
      // Server-stamped, and only 1 or 2 are ever honoured.
      const n = threads * (Number(data?.scoreMultiplier) === 2 ? 2 : 1);
      since += n;
      setTotal((t) => t + n);
    };
    socket?.on('gift-received', onGift);
    return () => { alive = false; socket?.off('gift-received', onGift); };
  }, [streamId]);

  const at = LADDER.findIndex((m) => total < m);
  const now = at === -1 ? LADDER.length : at;
  useEffect(() => {
    if (total === 0) return;
    const before = level.current;
    level.current = now;
    if (before === null || now <= before) return; // the first read is not an achievement
    setReached(LADDER[now - 1]);
    haptic('light');
    const t = setTimeout(() => setReached(null), 3200);
    return () => clearTimeout(t);
  }, [now, total]);

  const double = !!doubleImpact?.active;
  if (total === 0 && !double) return null;

  if (double && !reached) {
    const words = (
      <>
        <span className="min-w-0 flex-1 truncate text-chat text-secondary">
          <span className="font-[650] text-primary">Plus gifts count double</span>
          {total > 0 && at !== -1 && <span className="tabular-nums"> {total.toLocaleString()} of {LADDER[at].toLocaleString()}</span>}
        </span>
        {doubleImpact?.label && <span className="flex-none text-body text-secondary">{doubleImpact.label}</span>}
      </>
    );
    return plus || !plusPurchasable ? (
      <div className="flex min-h-[44px] items-center gap-3">{words}</div>
    ) : (
      <button type="button" onClick={() => openPlusPaywall('double_impact')} className="flex min-h-[44px] w-full items-center gap-3 text-left active:opacity-60">{words}</button>
    );
  }

  return (
    <div role="status" className="flex min-h-[44px] items-center gap-3">
      {reached || at === -1 ? (
        <span className="text-chat font-[650] text-primary">Goal reached: {currencyAmount(reached ?? LADDER[LADDER.length - 1])}</span>
      ) : (
        <>
          <span className="flex-none text-chat font-[650] text-primary">Room goal</span>
          <span aria-hidden className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-ink-800">
            <span
              className="block h-full w-full origin-left rounded-full bg-[rgb(var(--fg))] transition-transform duration-[260ms]"
              style={{ transform: `scaleX(${total / LADDER[at]})` }}
            />
          </span>
          <span className="flex-none text-body tabular-nums text-secondary">{total.toLocaleString()} of {LADDER[at].toLocaleString()}</span>
        </>
      )}
    </div>
  );
}
