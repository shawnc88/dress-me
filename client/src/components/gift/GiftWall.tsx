/**
 * What this creator's supporters sent this week. Public side: amounts are in
 * the app's currency, never what the creator receives.
 * GET /api/creators/:username/gift-wall. With nothing to show it is one line.
 */
import { useEffect, useState } from 'react';
import { getGift } from '@/lib/liveEffects/catalog';
import { Face } from '@/components/ui/Face';
import { currencyAmount } from '@/lib/currency';
import { firstName } from '@/lib/shows';
import { authHeaders } from '@/utils/api';
import { GiftArt } from './GiftArt';
import { PrizeInspector } from '@/components/touch';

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
  creatorName,
  onGift,
  refreshKey = 0,
}: {
  username: string;
  /** Kept for callers; the wall has one neutral look now. */
  accent?: string;
  creatorName: string;
  onGift?: () => void;
  /** Bump to re-read the wall after the viewer sends a gift. */
  refreshKey?: number;
}) {
  const [data, setData] = useState<GiftWallData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [look, setLook] = useState<{ giftType: string; count: number } | null>(null);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    fetch(`${API_URL}/api/creators/${encodeURIComponent(username)}/gift-wall`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setData(d && d.week ? d : null); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [username, refreshKey]);

  if (!loaded) return null;

  const threads = data?.week?.threads || 0;
  const fans = data?.week?.fans || 0;
  const first = firstName(creatorName || '') || 'them';

  if (threads <= 0) {
    return (
      <section aria-label="Gifts this week" className="mt-4 border-t border-hairline pt-4">
        <p className="text-body text-secondary">No gifts for {first} this week.</p>
        {onGift && <button type="button" onClick={onGift} className="q-btn q-btn-sm q-btn-quiet mt-3">Send a gift</button>}
      </section>
    );
  }

  const gifters = [...(data?.topGifters || [])].sort((a, b) => b.threads - a.threads).slice(0, 3);
  const podium = gifters.length === 3 ? [gifters[1], gifters[0], gifters[2]] : gifters;

  return (
    <section aria-label="Gifts this week" className="mt-4 border-t border-hairline pt-4">
      <h3 className="t-h2 text-primary">Gifts this week</h3>
      <p className="text-body tabular-nums text-secondary">{currencyAmount(threads)} from {fans} {fans === 1 ? 'person' : 'people'}</p>

      {(data?.topGifts || []).length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
          {data!.topGifts.slice(0, 3).map((g) => (
            <li key={g.giftType} className="flex">
              {/* The negative margin gives a 44 px touch area without moving the row. */}
              <button type="button" onClick={() => setLook(g)} aria-haspopup="dialog" className="-my-2 flex items-center gap-1.5 py-2 text-body tabular-nums text-primary active:opacity-60">
                <GiftArt id={g.giftType} size={28} />
                {g.count.toLocaleString()} {pluralLabel(g.giftType, g.count)}
              </button>
            </li>
          ))}
        </ul>
      )}

      {podium.length > 0 && (
        <ol className="mt-4 flex items-end justify-center gap-6">
          {podium.map((g) => {
            const isTop = g === gifters[0];
            return (
              <li key={g.userId} className="flex w-[88px] flex-col items-center text-center">
                <Face hueKey={g.username} name={g.displayName || g.username} src={g.avatarUrl} size={isTop ? 52 : 44} />
                <span className="mt-1.5 max-w-full truncate text-label font-[650] text-primary">{g.displayName || g.username}</span>
                <span className="text-label tabular-nums text-secondary">{g.threads.toLocaleString()}</span>
              </li>
            );
          })}
        </ol>
      )}

      {look && (
        <PrizeInspector
          open
          onClose={() => setLook(null)}
          item={{ kind: 'gift', giftId: look.giftType }}
          facts={[
            { label: `Sent to ${first} this week`, value: look.count.toLocaleString() },
            { label: 'Cost', value: currencyAmount(getGift(look.giftType).cost) },
          ]}
        />
      )}
    </section>
  );
}
