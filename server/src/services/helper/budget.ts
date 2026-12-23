import { prisma } from '../../utils/prisma';
import { env } from '../../config/env';

/**
 * What the paid reader may cost. Counted in the database, and taken before the
 * call is made, so a restart or a second server can never go past the limit.
 */

// Claude Haiku 5.5, in millionths of a dollar for one token: $0.10 and $0.50
// for a million (prompts of 100,000 tokens or fewer; ours is about 1,500).
const IN = 0.1;
const OUT = 0.5;
export const costOf = (inputTokens: number, outputTokens: number) => Math.ceil(inputTokens * IN + outputTokens * OUT);

export const capMicroUsd = () => Math.floor(env.HELPER_AI_MONTHLY_USD * 1_000_000);

export interface Hold { month: string; microUsd: number }

/** Sets the most this call could cost aside. Null when the person or the app has reached a limit. */
export async function hold(userId: string, microUsd: number, now = new Date()): Promise<Hold | null> {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const cap = capMicroUsd();
  const full = new Error('limit reached');
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.helperUse.createMany({ data: [{ userId, day }], skipDuplicates: true });
      // The check and the count are one statement, so two at once cannot both take the last place.
      const mine = await tx.helperUse.updateMany({ where: { userId, day, count: { lt: env.HELPER_AI_DAILY_LIMIT } }, data: { count: { increment: 1 } } });
      if (!mine.count) throw full;
      await tx.helperSpend.createMany({ data: [{ month }], skipDuplicates: true });
      const all = await tx.helperSpend.updateMany({ where: { month, microUsd: { lte: cap - microUsd } }, data: { microUsd: { increment: microUsd }, calls: { increment: 1 } } });
      if (!all.count) throw full;
      await tx.helperUse.deleteMany({ where: { userId, day: { lt: day } } }); // only today is needed
      return { month, microUsd };
    });
  } catch (err) {
    if (err === full) return null;
    throw err;
  }
}

/** The real cost is known: give back what was set aside above it. A call that failed keeps its full amount. */
export async function settle(h: Hold, microUsd: number): Promise<void> {
  const back = h.microUsd - Math.max(0, microUsd);
  if (back) await prisma.helperSpend.updateMany({ where: { month: h.month }, data: { microUsd: { decrement: back } } });
}
