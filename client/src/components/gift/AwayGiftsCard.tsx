import { useEffect, useState } from 'react';
import { GiftArt } from '@/components/gift/GiftArt';
import { Face } from '@/components/ui/Face';
import { getGift } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import { many } from '@/lib/spectacle/looks';
import { openReplay } from '@/lib/spectacle/replay';
import { creatorUsd, dollars } from '@/lib/money';
import { apiFetch } from '@/utils/api';

interface AwayItem {
  id: string;
  sender: { id: string; username: string; displayName: string; avatarUrl: string | null };
  giftType: string;
  threads: number;
  quantity?: number;
  cents?: number;
}
export interface AwayGifts {
  totalThreads: number;
  totalCents?: number;
  giftCount: number;
  fanCount: number;
  nextClearAt?: string | null;
  items: AwayItem[];
}

const usd = (cents?: number, threads?: number) =>
  typeof cents === 'number' && Number.isFinite(cents) ? dollars(cents / 100) : creatorUsd(threads || 0);
export const awayTotal = (d: AwayGifts) => usd(d.totalCents, d.totalThreads);

/** Gifts that came in while the creator was not live. Null when there are none, or before we know. */
export function useAwayGifts(on: boolean): AwayGifts | null {
  const [data, setData] = useState<AwayGifts | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    apiFetch<AwayGifts>('/api/threads/away').then((d) => { if (live && d.giftCount > 0) setData(d); }).catch(() => {});
    return () => { live = false; };
  }, [on]);
  return data;
}

/** The list, in a sheet. Opening it marks them seen, which is where the next list starts. */
export default function AwayGiftsCard({ data }: { data: AwayGifts }) {
  useEffect(() => { apiFetch('/api/threads/away/seen', { method: 'POST' }).catch(() => {}); }, []);
  const clears = data.nextClearAt && new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' }).format(new Date(data.nextClearAt));
  return (
    <div>
      <p className="t-h1 tabular-nums">{awayTotal(data)}</p>
      <p className="mt-1 text-body text-secondary">
        {data.giftCount === 1 ? '1 gift' : `${data.giftCount.toLocaleString('en-US')} gifts`} from {data.fanCount === 1 ? '1 person' : `${data.fanCount} people`}, on your page, clips and messages.
        {clears ? ` The next part is ready to pay out on ${clears}.` : ''}
      </p>
      <ul className="mt-3">
        {data.items.map((it) => (
          <li key={it.id} className="border-t border-hairline">
            <button type="button" aria-label={`${many(it.giftType, it.quantity ?? 1)} from ${it.sender?.displayName || 'someone'}. Play it again.`} onClick={() => openReplay({ giftType: it.giftType, count: it.quantity ?? 1, from: firstName(it.sender?.displayName || it.sender?.username || 'Someone') })} className="flex min-h-[64px] w-full items-center gap-3 py-2 text-left active:opacity-60">
            <Face hueKey={it.sender?.username} name={it.sender?.displayName || it.sender?.username || '?'} src={it.sender?.avatarUrl} />
            <span className="min-w-0 flex-1">
              <span className="t-name block truncate">{it.sender?.displayName || it.sender?.username || 'Someone'}</span>
              <span className="flex items-center gap-1.5 text-body text-secondary">
                <GiftArt id={it.giftType} size={22} />{getGift(it.giftType).label}{!!it.quantity && it.quantity > 1 && ` ×${it.quantity}`}
              </span>
            </span>
            <span className="text-body tabular-nums">{usd(it.cents, it.threads)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
