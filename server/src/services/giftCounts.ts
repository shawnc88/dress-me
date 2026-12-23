import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';

/**
 * How many gifts someone was sent. The one counting rule:
 *   - a gift row counts for its `quantity`: one send of 10 Roses is 10;
 *   - a club gift is one gift, however many people paid for it: every row with
 *     the same `poolId` together counts once.
 * Threads are always the stored figures added up, never count times price.
 */
export interface GiftRow {
  giftType: string;
  threads: number;
  quantity: number;
  poolId: string | null;
}
export interface GiftCount { type: string; count: number; threads: number }

type Client = { gift: { groupBy: Function } };

/** For code that already holds the rows. Most valuable first. */
export function foldGiftRows(rows: GiftRow[]): GiftCount[] {
  const byType = new Map<string, GiftCount>();
  const pools = new Set<string>();
  for (const g of rows) {
    const t = byType.get(g.giftType) ?? { type: g.giftType, count: 0, threads: 0 };
    byType.set(g.giftType, t);
    t.threads += g.threads;
    if (g.poolId === null) t.count += g.quantity;
    else if (!pools.has(g.poolId)) { pools.add(g.poolId); t.count += 1; }
  }
  return sorted([...byType.values()]);
}

export const countGifts = (rows: GiftRow[]): number => foldGiftRows(rows).reduce((n, g) => n + g.count, 0);

const sorted = (list: GiftCount[]) => list.sort((a, b) => b.threads - a.threads || a.type.localeCompare(b.type));

async function countBy(key: 'giftType' | 'streamId', where: Prisma.GiftWhereInput, client: Client) {
  const [plain, pooled] = await Promise.all([
    client.gift.groupBy({ by: [key], where: { AND: [where, { poolId: null }] }, _sum: { threads: true, quantity: true } }),
    client.gift.groupBy({ by: ['poolId', key], where: { AND: [where, { poolId: { not: null } }] }, _sum: { threads: true } }),
  ]);
  const out = new Map<string | null, { count: number; threads: number }>();
  const add = (k: string | null, count: number, threads: number) => {
    const t = out.get(k) ?? { count: 0, threads: 0 };
    out.set(k, { count: t.count + count, threads: t.threads + threads });
  };
  for (const g of plain) add(g[key], g._sum.quantity ?? 0, g._sum.threads ?? 0);
  for (const g of pooled) add(g[key], 1, g._sum.threads ?? 0);
  return out;
}

/** Gifts of each kind matching `where`. Most valuable first. */
export async function giftCountsByType(where: Prisma.GiftWhereInput, client: Client = prisma): Promise<GiftCount[]> {
  const map = await countBy('giftType', where, client);
  return sorted([...map].map(([type, t]) => ({ type: type as string, ...t })));
}

/** Gifts in each show matching `where`. Gifts sent outside a show are under null. */
export const giftCountsByStream = (where: Prisma.GiftWhereInput, client: Client = prisma) => countBy('streamId', where, client);
