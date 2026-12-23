import { prisma } from '../utils/prisma';

// ─── Gifted memberships as an entitlement ────────────────────────────────
//
// A sponsored seat is a `FanSubGrant`, not a `FanSubscription` (that table is
// @@unique([userId, creatorId]) with renewals keyed on
// providerSubscriptionId — a gift is not a subscription on the recipient's
// card at all). So the three places that ask "what tier is this viewer?" have
// to accept either, and they all go through this one helper:
//
//   1. services/streaming/chat.ts  → getSubscriptionBadge (chat badge)
//   2. routes/streams.ts           → restricted stream access
//   3. routes/fanSubscriptions.ts  → GET /check/:creatorId
//
// Keeping it in one function means a fourth read site can never drift.

export type FanTierName = 'SUPPORTER' | 'VIP' | 'INNER_CIRCLE';

export interface ActiveFanGrant {
  id: string;
  tierName: FanTierName;
  currentPeriodEnd: Date;
  granterId: string;
  months: number;
}

/**
 * The best live gifted tier this viewer holds for this creator, or null.
 * "Live" = status ACTIVE and the gifted period has not run out yet.
 */
export async function getActiveFanSubGrant(
  userId: string | null | undefined,
  creatorId: string | null | undefined,
  db: Pick<typeof prisma, 'fanSubGrant'> = prisma,
): Promise<ActiveFanGrant | null> {
  if (!userId || !creatorId) return null;
  try {
    const grants = await db.fanSubGrant.findMany({
      where: {
        recipientUserId: userId,
        creatorId,
        status: 'ACTIVE',
        currentPeriodEnd: { gt: new Date() },
      },
      select: { id: true, tierName: true, currentPeriodEnd: true, granterId: true, months: true },
    });
    if (grants.length === 0) return null;
    // A fan can hold more than one gifted seat for the same creator; the
    // highest tier wins (same rule the badge switch already implies).
    const rank: Record<FanTierName, number> = { SUPPORTER: 1, VIP: 2, INNER_CIRCLE: 3 };
    return grants.reduce((best, g) =>
      rank[g.tierName as FanTierName] > rank[best.tierName as FanTierName] ? g : best,
    ) as ActiveFanGrant;
  } catch {
    // Never let an entitlement *read* break chat or playback.
    return null;
  }
}
