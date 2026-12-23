import { useEffect, useState } from 'react';
import { GiftArt } from '@/components/gift/GiftArt';
import { firstName } from '@/lib/shows';
import { many } from '@/lib/spectacle/looks';
import { openReplay } from '@/lib/spectacle/replay';
import { apiFetch } from '@/utils/api';

interface Item { id: string; giftType: string; quantity: number; sender: { displayName: string } | null; club?: boolean }
/** What people sent in this show. A tap plays it again. Nothing shows when there were none, or we can't tell. */
export function ShowGifts({ streamId }: { streamId: string }) {
  const [data, setData] = useState<{ items: Item[]; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch<{ items: Item[]; total: number }>(`/api/threads/received?streamId=${encodeURIComponent(streamId)}`).then((d) => { if (live && d?.items?.length) setData(d); }).catch(() => {});
    return () => { live = false; };
  }, [streamId]);
  if (!data) return null;
  const list = data.items.slice(0, 12), left = data.total - list.reduce((n, g) => n + g.quantity, 0);
  return (
    <section aria-label="Gifts from this show" className="pt-5">
      <h2 className="t-h2">Gifts from this show</h2>
      <ul className="scrollbar-hide -mx-4 mt-2 flex items-start gap-1 overflow-x-auto px-4">
        {list.map((g) => {
          const from = g.club ? 'The club' : firstName(g.sender?.displayName || 'Someone');
          return (
            <li key={g.id} className="w-[76px] flex-none">
              <button type="button" aria-label={`${many(g.giftType, g.quantity)} from ${from}. Play it again.`} onClick={() => openReplay({ giftType: g.giftType, count: g.quantity, from })} className="flex w-full flex-col items-center py-1 active:opacity-60">
                <GiftArt id={g.giftType} size={48} />
                <span className="mt-1 w-full truncate text-center text-label font-medium text-secondary">{from}{g.quantity > 1 && ` ×${g.quantity}`}</span>
              </button>
            </li>
          );
        })}
        {left > 0 && <li className="flex h-14 flex-none items-center px-2 text-body text-secondary">and {left.toLocaleString('en-US')} more</li>}
      </ul>
    </section>
  );
}
