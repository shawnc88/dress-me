import { prisma } from '../utils/prisma';

/** What a card shows beside its heart and its gift. */
export interface Hearts { likes: number; liked: boolean; gifts: number }

/** Hearts and gifts on shows, live or recorded. `liked` is the viewer's own. */
export async function heartsOnStreams(ids: string[], viewerId?: string | null): Promise<(id: string) => Hearts> {
  if (!ids.length) return () => ({ likes: 0, liked: false, gifts: 0 });
  const where = { streamId: { in: ids } };
  const [likes, mine, gifts] = await Promise.all([
    prisma.streamLike.groupBy({ by: ['streamId'], where, _count: { _all: true } }),
    viewerId ? prisma.streamLike.findMany({ where: { ...where, userId: viewerId }, select: { streamId: true } }) : [],
    prisma.gift.groupBy({ by: ['streamId'], where, _count: { _all: true } }),
  ]);
  const l = new Map(likes.map((r) => [r.streamId, r._count._all]));
  const g = new Map(gifts.map((r) => [r.streamId, r._count._all]));
  const m = new Set(mine.map((r) => r.streamId));
  return (id) => ({ likes: l.get(id) ?? 0, liked: m.has(id), gifts: g.get(id) ?? 0 });
}

/** Adds the viewer's own like and the number of gifts to clips; `likesCount` is already on them. */
export async function withReelHearts<T extends { id: string }>(reels: T[], viewerId?: string | null): Promise<(T & { liked: boolean; giftCount: number })[]> {
  if (!reels.length) return [];
  const ids = reels.map((r) => r.id);
  const [mine, gifts] = await Promise.all([
    viewerId ? prisma.reelLike.findMany({ where: { reelId: { in: ids }, userId: viewerId }, select: { reelId: true } }) : [],
    prisma.gift.groupBy({ by: ['postId'], where: { surface: 'reel', postId: { in: ids } }, _count: { _all: true } }),
  ]);
  const m = new Set(mine.map((r) => r.reelId));
  const g = new Map(gifts.map((r) => [r.postId, r._count._all]));
  return reels.map((r) => ({ ...r, liked: m.has(r.id), giftCount: g.get(r.id) ?? 0 }));
}
