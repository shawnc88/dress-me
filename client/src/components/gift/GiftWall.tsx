/**
 * GiftWall — public proof that gifting this creator means something.
 *
 * The behavior has to keep its payoff even when the room is dark, so a gift
 * sent off stage shows up here immediately. Threads only on the public side —
 * what the creator receives is never shown to fans.
 *
 * GET /api/creators/:username/gift-wall (public, contract shape). When the
 * endpoint isn't deployed yet, or the week is empty, the section collapses to
 * one warm line — an empty shelf reads as "nobody comes here".
 */
import { useEffect, useState } from 'react';
import { Crown } from 'lucide-react';
import { getGift } from '@/lib/liveEffects/catalog';
import { GiftGlyph, Portrait, Threads } from './primitives';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface Gifter { userId: string; username: string; displayName: string; avatarUrl: string | null; threads: number }
export interface GiftWallData {
  week: { threads: number; fans: number };
  topGifts: Array<{ giftType: string; count: number }>;
  topGifters: Gifter[];
}

function pluralLabel(giftType: string, count: number): string {
  const label = getGift(giftType).label;
  if (count <= 1 || /s$/i.test(label)) return label;
  return `${label}s`;
}

export default function GiftWall({
  username,
  accent = '#F5C044',
  creatorName,
  onGift,
  refreshKey = 0,
}: {
  username: string;
  accent?: string;
  creatorName: string;
  onGift?: () => void;
  /** Bump to re-read the wall after the viewer sends a gift. */
  refreshKey?: number;
}) {
  const [data, setData] = useState<GiftWallData | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    fetch(`${API_URL}/api/creators/${encodeURIComponent(username)}/gift-wall`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setData(d && d.week ? d : null); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [username, refreshKey]);

  if (!loaded) return null;

  const threads = data?.week?.threads || 0;
  const fans = data?.week?.fans || 0;
  const first = (creatorName || '').trim().split(/\s+/)[0] || 'them';

  // No wall, no empty shelf — one line that still asks for the gift.
  if (threads <= 0) {
    return (
      <div className="mt-4 rounded-3xl border border-white/[0.07] bg-white/[0.02] px-4 py-4 text-center">
        <p className="text-[13px] text-secondary">
          No gifts yet — be the first name on {first}&rsquo;s wall.
        </p>
        {onGift && (
          <button onClick={onGift} className="btn-couture-ghost mt-2.5 min-h-[44px] !px-5 !py-2.5 text-[13px]">
            Send a gift
          </button>
        )}
      </div>
    );
  }

  const gifters = [...(data?.topGifters || [])].sort((a, b) => b.threads - a.threads).slice(0, 3);
  const podium = gifters.length === 3 ? [gifters[1], gifters[0], gifters[2]] : gifters;

  return (
    <section
      aria-label="Gift wall"
      className="mt-4 relative overflow-hidden rounded-3xl border border-white/[0.08] bg-white/[0.03] px-4 pt-4 pb-5"
    >
      <div
        className="pointer-events-none absolute inset-x-6 top-0 h-px"
        style={{ background: `linear-gradient(90deg, transparent, ${accent}77, transparent)` }}
        aria-hidden
      />
      <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-gold-400/80">Gift wall</p>
      <div className="mt-1 flex items-baseline justify-between gap-3">
        <h3 className="font-display text-[19px] font-extrabold tracking-tight text-white">This week</h3>
        <p className="text-[13px] font-bold text-gold-400">
          <Threads value={threads} /> <span className="font-semibold text-tertiary">· {fans} fans</span>
        </p>
      </div>

      {/* Top gift types — what this room actually sends */}
      {(data?.topGifts || []).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {data!.topGifts.slice(0, 3).map((g) => (
            <span
              key={g.giftType}
              className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-semibold text-primary"
            >
              <GiftGlyph id={g.giftType} className="h-3.5 w-3.5" />
              &times;{g.count} <span className="text-tertiary">{pluralLabel(g.giftType, g.count)}</span>
            </span>
          ))}
        </div>
      )}

      {/* The podium — the week's three loudest fans, by Threads */}
      {podium.length > 0 && (
        <ol className="mt-4 flex items-end justify-center gap-5">
          {podium.map((g, i) => {
            const isTop = podium.length === 3 ? i === 1 : i === 0;
            return (
              <li key={g.userId} className="flex flex-col items-center">
                {isTop && <Crown className="mb-1 h-3.5 w-3.5 text-gold-400" aria-label="Top gifter" />}
                <Portrait src={g.avatarUrl} size={isTop ? 48 : 36} accent={accent} ring={isTop} alt="" />
                <span className="mt-1.5 max-w-[84px] truncate text-[11px] font-semibold text-primary">
                  {g.displayName || `@${g.username}`}
                </span>
                <span className="text-[11px] font-bold tabular-nums text-gold-400">{g.threads.toLocaleString()}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
