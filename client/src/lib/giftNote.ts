import { GIFTS } from '@/lib/liveEffects/catalog';
import { firstName } from '@/lib/shows';
import type { Replay } from '@/lib/spectacle/replay';

/** The gift a notification is about, or null when it does not say. The count only when it comes out whole. */
export function giftOf(data: any, body?: string): Replay | null {
  const g = GIFTS.find((x) => x.id === data?.giftType);
  if (!g) return null;
  const n = Number(data.threads) / g.cost, name = data.senderName || body?.match(/^(.+?) (?:sent|gave) /)?.[1];
  return { giftType: g.id, count: Number.isInteger(n) && n > 0 ? n : 1, from: name ? firstName(name) : 'Someone' };
}
