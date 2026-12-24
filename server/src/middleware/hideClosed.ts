import type { Request, Router } from 'express';
import { rawPrisma } from '../utils/prisma';
import { NOBODY, closedAccounts } from '../services/closedAccounts';
import { readToken } from './auth';

// A closed account is not there for anyone but the owners. A route that takes
// the id of a person, or of something of theirs, says so once here. The id is
// then swapped for one nobody has, so the route itself gives exactly the answer
// it gives for something that never existed.

type Closed = Awaited<ReturnType<typeof closedAccounts>>;
const byCreator = (row: { creatorId: string } | null, closed: Closed) => !!row && closed.creatorIds.has(row.creatorId);

const OF_CLOSED = {
  user: (id: string, closed: Closed) => closed.userIds.has(id),
  username: (name: string, closed: Closed) => closed.usernames.has(name),
  creator: (id: string, closed: Closed) => closed.creatorIds.has(id),
  stream: async (id: string, closed: Closed) => byCreator(await rawPrisma.stream.findUnique({ where: { id }, select: { creatorId: true } }), closed),
  reel: async (id: string, closed: Closed) => byCreator(await rawPrisma.reel.findUnique({ where: { id }, select: { creatorId: true } }), closed),
  story: async (id: string, closed: Closed) => byCreator(await rawPrisma.story.findUnique({ where: { id }, select: { creatorId: true } }), closed),
  giveaway: async (id: string, closed: Closed) => byCreator(await rawPrisma.giveaway.findUnique({ where: { id }, select: { creatorId: true } }), closed),
  post: async (id: string, closed: Closed) => {
    const post = await rawPrisma.post.findUnique({ where: { id }, select: { userId: true } });
    return !!post && closed.userIds.has(post.userId);
  },
};

/** hideClosed(router, { creatorId: 'creator' }): what each `:name` in this router's paths stands for. */
export function hideClosed(router: Router, params: Record<string, keyof typeof OF_CLOSED>): void {
  for (const [name, kind] of Object.entries(params)) {
    router.param(name, async (req: Request, _res, next, id: string) => {
      try {
        const closed = await closedAccounts();
        if (closed.userIds.size && (await OF_CLOSED[kind](id, closed))) {
          // This runs before the route's own sign-in check, so it reads the sign-in itself.
          const viewer = readToken(req.headers.authorization?.replace(/^Bearer /, ''));
          if (viewer?.role !== 'ADMIN') req.params[name] = NOBODY;
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  }
}
