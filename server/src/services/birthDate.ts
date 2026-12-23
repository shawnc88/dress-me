import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { isPossibleBirthDate, isTimeZone, todayIn, type CalendarDate } from '../utils/age';
import { ageStatus, type AgeStatus } from './ageCheck';
import { alertOwners } from './ownerAlerts';
import { endShow, stopOutput } from './endShow';
import { createNotification } from './notifications';
import { removeGuest } from './suite/guests';
import { enableMuxStream, isMuxConfigured } from './streaming/mux';

// Saving and correcting a birth date, and what follows from it. The date is
// private: never put it, or an error that quotes it, in a log or a message.

function checked(date: CalendarDate, timeZone: string | null): Date {
  if (!isPossibleBirthDate(date, todayIn(timeZone))) {
    throw new AppError(400, "That date doesn't look right. Check it and try again.").withCode('BIRTH_DATE_INVALID');
  }
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

/** Prisma quotes the values it was given in some errors, so none of them get out. */
const notSaved = () => new AppError(503, "That didn't save. Try again in a moment.");

/** Someone's own answer. The first one counts; answering again changes nothing. */
export async function giveBirthDate(userId: string, date: CalendarDate, zone?: string): Promise<AgeStatus> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true, displayName: true, deletedAt: true },
  });
  if (!user || user.deletedAt) throw new AppError(404, 'Account not found');

  const before = await ageStatus(userId);
  if (before !== 'not_given') return before;

  const timeZone = isTimeZone(zone) ? zone : null;
  const birthDate = checked(date, timeZone);
  const { count } = await prisma.ageCheck
    .createMany({ data: [{ userId, birthDate, timeZone }], skipDuplicates: true })
    .catch(() => { throw notSaved(); });
  const status = await ageStatus(userId);
  if (!count) return status; // two taps at once: the other one was first

  await apply(userId, status);
  if (status === 'under_18') {
    void alertOwners({
      type: 'owner_age',
      title: `${user.displayName} says they are under 18`,
      body: `@${user.username} can't go live or get gifts. The rest of their account works as before. If it was a mistake, you can correct it under Users.`,
      path: `/admin/users?search=${encodeURIComponent(user.username)}`,
      action: 'Open Users',
      aboutUserId: userId,
    });
  }
  return status;
}

/** An owner puts a wrong date right. */
export async function correctBirthDate(userId: string, date: CalendarDate, ownerId: string): Promise<AgeStatus> {
  const [user, row] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { deletedAt: true } }),
    prisma.ageCheck.findUnique({ where: { userId }, select: { timeZone: true } }),
  ]);
  if (!user || user.deletedAt) throw new AppError(404, 'User not found');
  const data = { birthDate: checked(date, row?.timeZone ?? null), correctedById: ownerId, correctedAt: new Date() };
  await prisma.ageCheck
    .upsert({ where: { userId }, create: { userId, ...data }, update: data })
    .catch(() => { throw notSaved(); });
  const status = await ageStatus(userId);
  logger.info(`Birth date of ${userId} corrected by owner ${ownerId}`);
  await apply(userId, status);
  return status;
}

async function apply(userId: string, status: AgeStatus): Promise<void> {
  // The answer is saved; what follows must not turn it into an error.
  const work = status === 'adult' ? openShows(userId) : takeOffAir(userId);
  // An old "add your birth date" notice must not ask someone who has answered.
  const notices = prisma.notification.deleteMany({ where: { userId, type: 'age_needed' } });
  await Promise.all([work, notices]).catch((err) => logger.error(`After age check of ${userId}: ${err?.message || err}`));
}

/**
 * Let Mux take pictures again for shows that were turned away. One that can't be
 * opened now stays on the list, and is tried again when its creator starts it.
 */
export async function openShows(userId: string): Promise<void> {
  if (!isMuxConfigured()) return;
  const held = await prisma.heldShow.findMany({ where: { userId }, select: { streamId: true } });
  for (const { streamId } of held) {
    try {
      const show = await prisma.stream.findFirst({ where: { id: streamId, status: 'SCHEDULED' }, select: { muxStreamId: true } });
      if (show?.muxStreamId) await enableMuxStream(show.muxStreamId);
      await prisma.heldShow.deleteMany({ where: { streamId } });
    } catch (err: any) {
      logger.error(`Stream ${streamId}: Mux not turned back on: ${err?.message || err}`);
    }
  }
}

async function takeOffAir(userId: string): Promise<void> {
  const [shows, places] = await Promise.all([
    prisma.stream.findMany({
      where: { creator: { userId }, OR: [{ status: 'LIVE' }, { status: 'SCHEDULED', livekitEgressId: { not: null } }] },
    }),
    prisma.suiteInvite.findMany({
      where: { userId, status: { in: ['PENDING', 'ACCEPTED'] }, suite: { status: { not: 'ENDED' } } },
      select: { suite: { select: { streamId: true } } },
    }),
  ]);
  await Promise.all([
    ...shows.map((s) => (s.status === 'LIVE' ? endShow(s) : hold(s, userId))),
    ...places.map((p) => removeGuest(p.suite.streamId, userId)),
  ]);
}

type Held = Parameters<typeof stopOutput>[0];

/** Stop what is going out but keep the show booked. */
async function hold(show: Held, userId: string): Promise<void> {
  await prisma.heldShow.createMany({ data: [{ streamId: show.id, userId }], skipDuplicates: true });
  await stopOutput(show);
  await prisma.stream.update({ where: { id: show.id }, data: { livekitEgressId: null } });
}

/** An interrupted live may come back this long after it dropped. */
const DROPPED_MS = 10 * 60 * 1000;

/**
 * A picture has reached Mux. True when its creator may not be on air: it has
 * been turned away and must not be marked live. Streaming software only needs
 * a stream key, so this is the one check every way in has to pass.
 */
export async function turnedAway(muxStreamId: string): Promise<boolean> {
  const show = await prisma.stream.findFirst({ where: { muxStreamId }, include: { creator: { select: { userId: true } } } });
  if (!show) return false;
  const { userId } = show.creator;
  const status = await ageStatus(userId);
  if (status === 'adult') return false;
  // A live from before this check existed carries on, dropped connection included.
  const dropped = show.status === 'ENDED' && !!show.startedAt && !!show.endedAt && Date.now() - show.endedAt.getTime() < DROPPED_MS;
  if (status === 'not_given' && (show.status === 'LIVE' || dropped)) return false;

  logger.info(`Stream ${show.id}: turned away, age check is ${status}`);
  if (show.status === 'LIVE') await endShow(show);
  else await hold(show, userId);
  if (status === 'not_given') {
    await createNotification({
      userId,
      type: 'age_needed',
      title: "Your show didn't start",
      body: 'We need your birth date first. Tap to add it, then start again.',
      data: { url: '/dashboard/go-live?birthday=1' },
      url: '/dashboard/go-live?birthday=1',
    }).catch(() => {});
  }
  return true;
}
