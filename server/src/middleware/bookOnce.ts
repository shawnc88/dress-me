import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from './error';
import { prisma } from '../utils/prisma';

/** Making a show takes seconds. A claim older than this belongs to a server that stopped. */
const STALE_MS = 2 * 60_000;
const press = z.object({ attemptId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), scheduledFor: z.string().datetime() });

/**
 * One show for one press of "Yes, schedule it", however often the request
 * arrives: a double tap, a retry after a lost answer, two servers at once.
 * Only for requests that say which press they are; every other one goes
 * through as before. It never decides who may book: the route behind it does.
 */
export async function bookOnce(req: Request, res: Response, next: NextFunction) {
  if (req.body?.attemptId === undefined) return next();
  try {
    const body = press.safeParse(req.body);
    if (!body.success) throw new AppError(400, 'That show could not be booked. Try again.');
    const { attemptId } = body.data;
    const scheduledFor = new Date(body.data.scheduledFor);
    const userId = req.user!.userId;
    const where = { userId, attemptId };
    const read = () => prisma.bookedOnce.findUnique({ where: { userId_attemptId: where } });

    const sameShow = async (streamId: string) => {
      const stream = await prisma.stream.findFirst({ where: { id: streamId, creator: { userId } } });
      if (!stream) throw new AppError(410, 'That show was removed. Ask for it again.').withCode('SHOW_GONE');
      const { muxStreamKey: _key, ...shown } = stream;
      res.json({ stream: shown, playbackId: stream.muxPlaybackId });
    };

    const earlier = await read();
    if (earlier?.streamId) return await sameShow(earlier.streamId);

    if (scheduledFor.getTime() <= Date.now()) throw new AppError(400, 'That time has already gone. Pick a later one.').withCode('TIME_PASSED');
    // Also what catches a press whose show was made just before its server stopped.
    const showThen = () => prisma.stream.findFirst({ where: { creator: { userId }, status: 'SCHEDULED', scheduledFor }, select: { id: true } });
    let taken = await showThen();
    const alreadyBooked = () => new AppError(409, 'You already have a show booked for that time.').withCode('ALREADY_BOOKED');
    if (taken && !earlier) throw alreadyBooked();

    // One statement: of two that race, one gets the row.
    const claim = await prisma.bookedOnce.createMany({ data: [where], skipDuplicates: true });
    if (!claim.count) {
      const old = await prisma.bookedOnce.updateMany({ where: { ...where, streamId: null, createdAt: { lt: new Date(Date.now() - STALE_MS) } }, data: { createdAt: new Date() } });
      if (!old.count) {
        const now = await read();
        if (now?.streamId) return await sameShow(now.streamId);
        throw new AppError(409, 'Your show is still being booked. Give it a moment.').withCode('STILL_BOOKING');
      }
      if (taken) { await prisma.bookedOnce.updateMany({ where, data: { streamId: taken.id } }); return await sameShow(taken.id); }
    }

    // Two different presses for the same moment (two tabs, two phones): only
    // one at a time may be making a show for it. The place is given back when
    // the show is there or was refused, so the look below sees what came of it.
    const free = () => prisma.bookedOnce.deleteMany({ where: { ...where, streamId: null } });
    const slot = { userId, attemptId: `at:${scheduledFor.toISOString()}` };
    const since = new Date();
    await prisma.bookedOnce.deleteMany({ where: { ...slot, createdAt: { lt: new Date(Date.now() - STALE_MS) } } });
    const place = await prisma.bookedOnce.createMany({ data: [{ ...slot, createdAt: since }], skipDuplicates: true });
    const leave = () => (place.count ? prisma.bookedOnce.deleteMany({ where: { ...slot, createdAt: since } }) : Promise.resolve());
    if (!place.count) {
      await free();
      throw new AppError(409, 'Your show is still being booked. Give it a moment.').withCode('STILL_BOOKING');
    }
    taken = await showThen();
    if (taken) {
      await Promise.all([free(), leave()]);
      throw alreadyBooked();
    }

    // The answer is kept before it is sent, so a repeat finds the show. A
    // refusal or a fault frees the press to be tried again.
    const send = res.json.bind(res);
    res.json = (answer: any) => {
      const streamId = res.statusCode < 300 ? answer?.stream?.id : undefined;
      const keep = streamId ? prisma.bookedOnce.updateMany({ where, data: { streamId } }) : free();
      Promise.allSettled([keep, leave()]).then(() => send(answer));
      return res;
    };
    next();
  } catch (err) {
    next(err);
  }
}
