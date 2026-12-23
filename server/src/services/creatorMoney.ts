import { prisma } from '../utils/prisma';

/** Threads a creator has received but can't withdraw yet (gift hold). */
export async function heldThreadsFor(
  creatorId: string,
  client: { gift: { aggregate: Function; findFirst: Function } } = prisma as any,
): Promise<{ heldThreads: number; nextClearAt: string | null }> {
  const now = new Date();
  const [agg, next] = await Promise.all([
    client.gift.aggregate({
      where: { creatorId, holdUntil: { gt: now } },
      _sum: { threads: true },
    }),
    client.gift.findFirst({
      where: { creatorId, holdUntil: { gt: now } },
      orderBy: { holdUntil: 'asc' },
      select: { holdUntil: true },
    }),
  ]);
  return {
    heldThreads: agg._sum.threads || 0,
    nextClearAt: next?.holdUntil ? next.holdUntil.toISOString() : null,
  };
}
