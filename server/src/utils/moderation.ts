import { prisma } from './prisma';
import { closedCreatorIds, closedUserIds } from '../services/closedAccounts';

/**
 * User-generated-content safety helpers (App Store Guideline 1.2).
 *
 * When a user blocks someone, that person's content must disappear from the
 * blocker's feed instantly. Content (streams, reels) is keyed by CreatorProfile
 * id, but blocks are stored as User ids — so we resolve both directions and
 * translate to the CreatorProfile ids that feed queries filter on.
 */

/**
 * Everyone this person is not to see: whoever they blocked, whoever blocked
 * them, and every closed account, which is not there for anybody. With nobody
 * signed in that leaves the closed ones.
 */
export async function getBlockedUserIds(
  userId: string | null | undefined,
  db: Pick<typeof prisma, 'userBlock'> = prisma,
): Promise<Set<string>> {
  const ids = new Set(await closedUserIds());
  if (!userId) return ids;
  ids.delete(userId);
  const blocks = await db.userBlock.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true },
  });
  for (const b of blocks) {
    ids.add(b.blockerId === userId ? b.blockedId : b.blockerId);
  }
  return ids;
}

/** CreatorProfile ids whose content must be hidden from this user's feeds. */
export async function getBlockedCreatorIds(userId: string | null | undefined): Promise<Set<string>> {
  const [userIds, closed, closedCreators] = await Promise.all([getBlockedUserIds(userId), closedUserIds(), closedCreatorIds()]);
  const blocked = [...userIds].filter((id) => !closed.has(id));
  if (blocked.length === 0) return new Set(closedCreators);
  const profiles = await prisma.creatorProfile.findMany({
    where: { userId: { in: blocked } },
    select: { id: true },
  });
  return new Set([...closedCreators, ...profiles.map(p => p.id)]);
}

/** Resolve a CreatorProfile id to its owning User id (block/report operate on User ids). */
export async function creatorIdToUserId(creatorId: string): Promise<string | null> {
  const profile = await prisma.creatorProfile.findUnique({
    where: { id: creatorId },
    select: { userId: true },
  });
  return profile?.userId ?? null;
}

/**
 * A real person who may be shown to others: not hidden, not deleted, and not
 * one of our own house, review or test accounts.
 */
export const LISTED_PERSON = {
  hiddenFromPublic: false,
  NOT: [
    { username: { startsWith: 'deleted_' } },
    { username: { startsWith: 'bwm.' } },
    { username: { in: ['bewithme', 'ava_live', 'appreviewer'] } },
    { email: { endsWith: '@bewithme.live', mode: 'insensitive' as const } },
    { email: { endsWith: '@example.com', mode: 'insensitive' as const } },
  ],
};

// ─── Curated-out accounts (hiddenFromPublic) ─────────────────────────────
//
// `User.hiddenFromPublic` is a curation switch, not a ban: the account logs
// in and uses the app normally, it just never appears in a PUBLIC list.
// Reel and Story rows carry a plain `creatorId` string with no relation to
// filter through, so feeds need the id SET. Cached 60 s — same policy as the
// badge/flair caches, and the switch is flipped by hand in /admin.

let hiddenCreatorCache: { ids: Set<string>; expiresAt: number } | null = null;

export async function getHiddenCreatorIds(): Promise<Set<string>> {
  if (hiddenCreatorCache && Date.now() < hiddenCreatorCache.expiresAt) {
    return hiddenCreatorCache.ids;
  }
  let ids = new Set<string>();
  try {
    const rows = await prisma.creatorProfile.findMany({
      where: { user: { hiddenFromPublic: true } },
      select: { id: true },
    });
    ids = new Set(rows.map((r) => r.id));
  } catch {
    // A failed read must never hide the whole catalogue.
    return hiddenCreatorCache?.ids ?? new Set();
  }
  hiddenCreatorCache = { ids, expiresAt: Date.now() + 60_000 };
  return ids;
}

/** Call after flipping the switch so the next feed read is correct. */
export function invalidateHiddenCreators() {
  hiddenCreatorCache = null;
}
