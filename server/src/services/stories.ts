import { prisma } from '../utils/prisma';
import { getBlockedCreatorIds, getHiddenCreatorIds } from '../utils/moderation';

/**
 * Unexpired stories grouped by creator, newest first. Leaves out curated-out
 * and deleted accounts, and anyone blocked either way for this viewer.
 */
export async function getActiveStoryGroups(viewerId: string | null | undefined) {
  const out = [...(await getHiddenCreatorIds()), ...(await getBlockedCreatorIds(viewerId))];
  const stories = await prisma.story.findMany({
    where: { expiresAt: { gt: new Date() }, ...(out.length ? { creatorId: { notIn: out } } : {}) },
    orderBy: { createdAt: 'desc' },
  });
  const creatorIds = [...new Set(stories.map((s) => s.creatorId))];
  const creators = await prisma.creatorProfile.findMany({
    where: { id: { in: creatorIds }, user: { username: { not: { startsWith: 'deleted_' } } } },
    select: { id: true, user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  const userOf = new Map(creators.map((c) => [c.id, c.user]));
  return creatorIds.flatMap((creatorId) => {
    const user = userOf.get(creatorId);
    return user ? [{ creatorId, user, stories: stories.filter((s) => s.creatorId === creatorId) }] : [];
  });
}
