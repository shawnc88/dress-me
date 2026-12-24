import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { ADULT_AGE, ageOn, isLikelySlip, isPossibleBirthDate, isTimeZone, todayIn, type CalendarDate } from '../utils/age';
import { SUPPORT_EMAIL, ageStatus, ageStatuses, type AgeStatus } from './ageCheck';
import { closedAccounts, closedAccountsChanged, isStaff } from './closedAccounts';
import { settleClosed, signOutEverywhere } from './closeAccount';
import { endShow, stopOutput } from './endShow';
import { createNotification } from './notifications';
import { rollRecurringShow } from './recurrence';
import { removeGuest } from './suite/guests';
import { endCallsOf, stopVideoCalls } from '../routes/calls';
import { enableMuxStream, isMuxConfigured } from './streaming/mux';

// Saving and correcting a birth date, and what follows from it. The date is
// private: never put it, or an error that quotes it, in a log or a message.

function checked(date: CalendarDate, timeZone: string | null): Date {
  if (!isPossibleBirthDate(date, todayIn(timeZone))) {
    throw new AppError(400, "That date doesn't look right. Check it and try again.").withCode('BIRTH_DATE_INVALID');
  }
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

/** `sure` = they were shown the age it makes them and said it is right. An app that can't ask them never sends it. */
function checkedAnswer(date: CalendarDate, zone: string | undefined, sure: boolean) {
  const timeZone = isTimeZone(zone) ? zone : null;
  const birthDate = checked(date, timeZone);
  const age = ageOn(date, todayIn(timeZone));
  if (!sure && isLikelySlip(age)) throw new AppError(400, 'Check the year.').withCode('BIRTH_DATE_INVALID');
  return { age, row: { birthDate, timeZone } };
}

/** A birthday given while signing up, ready to save with the account. Under 18 there is no account to save it with. */
export function birthDateForSignUp(date: CalendarDate, zone?: string, sure = false) {
  const { age, row } = checkedAnswer(date, zone, sure || ageOn(date, todayIn(zone)) < ADULT_AGE);
  if (age < ADULT_AGE) {
    throw new AppError(403, `Be With Me is for people 18 and over. If the date was a mistake, write to ${SUPPORT_EMAIL}.`).withCode('UNDER_18');
  }
  return row;
}

/** Prisma quotes the values it was given in some errors, so none of them get out. */
const notSaved = () => new AppError(503, "That didn't save. Try again in a moment.");

/** Owners and the team's own account reopen other people's, so a slip must not lock them out of their own. */
const refuseStaff = () => new AppError(400, 'This account helps run Be With Me, so it can\'t have a birthday under 18. Check the year.')
  .withCode('BIRTH_DATE_INVALID');

/**
 * Someone's own answer. The first one counts; answering again changes nothing.
 * Under 18 closes the account, so that is saved only with `closes`: they were
 * told so and said yes. An older app can't tell them. It never sends `closes`,
 * goes back to its form, and shows the words below as they are.
 */
export async function giveBirthDate(userId: string, date: CalendarDate, zone?: string, sure = false, closes = false): Promise<AgeStatus> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true, role: true, deletedAt: true },
  });
  if (!user || user.deletedAt) throw new AppError(404, 'Account not found');

  const before = await ageStatus(userId);
  if (before !== 'not_given') return before;

  const { age, row } = checkedAnswer(date, zone, sure);
  if (age < ADULT_AGE) {
    if (isStaff(user)) throw refuseStaff();
    if (!closes) {
      throw new AppError(400, 'Be With Me is for people 18 and over. Wrong date? Fix it here. If it is right, close the app, open it again and answer there.')
        .withCode('BIRTH_DATE_INVALID', { closes: true });
    }
  }
  const { count } = await prisma.ageCheck
    .createMany({ data: [{ userId, ...row }], skipDuplicates: true })
    .catch(() => { throw notSaved(); });
  const status = await ageStatus(userId);
  if (!count) return status; // two taps at once: the other one was first

  await apply(userId, status, isStaff(user));
  return status;
}

/** An owner puts a wrong date right. One that closes the account needs `closes`: the form warned them. */
export async function correctBirthDate(userId: string, date: CalendarDate, ownerId: string, closes = false): Promise<AgeStatus> {
  const [user, row] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { username: true, role: true, deletedAt: true } }),
    prisma.ageCheck.findUnique({ where: { userId }, select: { timeZone: true, createdAt: true } }),
  ]);
  if (!user || user.deletedAt) throw new AppError(404, 'User not found');
  const before = await ageStatus(userId);
  const birthDate = checked(date, row?.timeZone ?? null);
  if (ageOn(date, todayIn(row?.timeZone)) < ADULT_AGE) {
    if (isStaff(user)) throw refuseStaff();
    if (!closes && before !== 'under_18') {
      throw new AppError(400, 'That date makes them under 18, so saving it closes their account. Reload this page to confirm it.')
        .withCode('BIRTH_DATE_INVALID', { closes: true });
    }
  }
  const data = { birthDate, correctedById: ownerId, correctedAt: new Date() };
  await prisma.ageCheck
    .upsert({ where: { userId }, create: { userId, ...data }, update: data })
    .catch(() => { throw notSaved(); });
  const status = await ageStatus(userId);
  logger.info(`Birth date of ${userId} corrected by owner ${ownerId}`);
  await apply(userId, status, isStaff(user));
  if (row && before === 'under_18' && status === 'adult') await rollSkippedShows(userId, row.createdAt);
  return status;
}

/** Weekly shows that ended while their creator counted as under 18 got no next date. Give them one now. */
async function rollSkippedShows(userId: string, since: Date): Promise<void> {
  const ended = await prisma.stream.findMany({
    where: { creator: { userId }, recurrenceRule: 'weekly', status: { in: ['ENDED', 'ARCHIVED'] }, endedAt: { gte: since } },
    select: { id: true },
    orderBy: { endedAt: 'desc' },
  });
  for (const { id } of ended) await rollRecurringShow(id); // one at a time: it skips a show that already has a next date
}

async function apply(userId: string, status: AgeStatus, staff: boolean): Promise<void> {
  closedAccountsChanged();
  // The answer is saved; what follows must not turn it into an error.
  // Not asked of the list in memory: that can be an old one while the database is away.
  const closed = status === 'under_18' && !staff;
  const work = status === 'adult'
    ? [openShows(userId)]
    : closed
      ? [takeOffAir(userId), endCallsOf(userId), signOutEverywhere(userId)]
      : [takeOffAir(userId), stopVideoCalls(userId)];
  // An old "add your birth date" notice must not ask someone who has answered.
  const notices = prisma.notification.deleteMany({ where: { userId, type: 'age_needed' } });
  // Each on its own: one that fails must not hide or cut short another.
  for (const done of await Promise.allSettled([...work, notices])) {
    if (done.status === 'rejected') logger.error(`After age check of ${userId}: ${done.reason?.message || done.reason}`);
  }
  // Stripe is asked once per membership, which can take a while: they don't wait for it.
  if (closed) void settleOne(userId);
}

const settling = new Set<string>();

async function settleOne(userId: string): Promise<void> {
  if (settling.has(userId)) return;
  settling.add(userId);
  await settleClosed(userId)
    .catch((err) => logger.error(`Closed account ${userId} not settled, tried again within the hour: ${err?.message || err}`))
    .finally(() => settling.delete(userId));
}

/**
 * Shortly after a start and every hour: everything that follows from a closed
 * account, for whatever was missed. A restart in the middle, Stripe being away,
 * a payment that came in late, or an answer from before accounts were closed.
 */
export async function sweepClosedAccounts(): Promise<void> {
  for (const userId of (await closedAccounts()).userIds) {
    const work = [takeOffAir(userId), endCallsOf(userId), signOutEverywhere(userId)];
    for (const done of await Promise.allSettled(work)) {
      if (done.status === 'rejected') logger.error(`Closed account ${userId}: ${done.reason?.message || done.reason}`);
    }
    await settleOne(userId);
  }
}

/**
 * Let Mux take pictures again for shows that were turned away. One that can't be
 * opened now stays on the list, and is tried again when its creator starts it.
 */
export async function openShows(userId: string): Promise<void> {
  if (!isMuxConfigured()) return;
  const held = await prisma.heldShow.findMany({ where: { userId, closed: true }, select: { streamId: true } });
  for (const { streamId } of held) {
    try {
      const show = await prisma.stream.findUnique({ where: { id: streamId }, select: { muxStreamId: true } });
      if (show?.muxStreamId) await enableMuxStream(show.muxStreamId);
      await prisma.heldShow.updateMany({ where: { streamId }, data: { closed: false } });
    } catch (err: any) {
      logger.error(`Stream ${streamId}: Mux not turned back on: ${err?.message || err}`);
    }
  }
}

/** Every few minutes: people who turned 18, and keys Mux would not open the first time. */
export async function openAllowedShows(): Promise<void> {
  const held = await prisma.heldShow.findMany({ where: { closed: true }, distinct: ['userId'], select: { userId: true } });
  const ages = await ageStatuses(held.map((h) => h.userId));
  for (const { userId } of held) if (ages.get(userId) === 'adult') await openShows(userId);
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

/** Put on record that this picture was turned away, so its recording is never published. */
async function noteTurnedAway(streamId: string, userId: string, assetId?: string): Promise<void> {
  await prisma.heldShow.upsert({
    where: { streamId },
    create: { streamId, userId, assetIds: assetId ? [assetId] : [] },
    update: { closed: true, ...(assetId ? { assetIds: { push: assetId } } : {}) },
  });
}

/** Stop what is going out but keep the show booked. */
async function hold(show: Held, userId: string, assetId?: string): Promise<void> {
  await noteTurnedAway(show.id, userId, assetId);
  await stopOutput(show);
  await prisma.stream.update({ where: { id: show.id }, data: { livekitEgressId: null } });
}

/** An interrupted live may come back this long after it dropped. */
const DROPPED_MS = 10 * 60 * 1000;
/** No live runs longer than this: after it, coming back is a new start. */
const LONGEST_SHOW_MS = 12 * 60 * 60 * 1000;

/**
 * A picture has reached Mux. May its creator be on air?
 *   start  yes
 *   same   yes, as the same live as before: its start time stays, so it can't be stretched for ever
 *   away   no: it has been turned away and must not be marked live
 * Streaming software only needs a stream key, so this is the one check every way in has to pass.
 */
export async function admitShow(muxStreamId: string, assetId?: string): Promise<'start' | 'same' | 'away'> {
  const show = await prisma.stream.findFirst({ where: { muxStreamId }, include: { creator: { select: { userId: true } } } });
  if (!show) return 'start';
  const { userId } = show.creator;
  const status = await ageStatus(userId);
  if (status === 'adult') return 'start';
  // A live from before this check existed carries on, dropped connection included.
  // It is ARCHIVED instead of ENDED once its recording is ready.
  const dropped = ['ENDED', 'ARCHIVED'].includes(show.status) && !!show.startedAt && !!show.endedAt
    && Date.now() - show.endedAt.getTime() < DROPPED_MS && Date.now() - show.startedAt.getTime() < LONGEST_SHOW_MS;
  if (status === 'not_given' && (show.status === 'LIVE' || dropped)) return show.startedAt ? 'same' : 'start';

  logger.info(`Stream ${show.id}: turned away, age check is ${status}`);
  if (show.status === 'LIVE') {
    await noteTurnedAway(show.id, userId, assetId); // first: the recording can be ready while the show is ending
    await endShow(show);
    // Ending a show gives up its hold. Without a name for the recording, the hold is all that keeps it back.
    if (!assetId) await noteTurnedAway(show.id, userId);
  } else await hold(show, userId, assetId);
  if (status === 'not_given') {
    await createNotification({
      userId,
      type: 'age_needed',
      title: "Your show didn't start",
      body: 'Tap to add your birthday, then start again. If nothing opens, reopen the app soon.',
      data: { url: '/dashboard/go-live?birthday=1' },
      url: '/dashboard/go-live?birthday=1',
    }).catch(() => {});
  }
  return 'away';
}

/** True when a recording is the few seconds before a show was turned away, not the show. */
export async function wasTurnedAway(muxStreamId: string, assetId: string): Promise<boolean> {
  const show = await prisma.stream.findFirst({ where: { muxStreamId }, select: { id: true } });
  const held = show && (await prisma.heldShow.findUnique({ where: { streamId: show.id } }));
  if (!held) return false;
  // Mux names the recording as the picture arrives. If it didn't, nothing is published while the key is closed.
  return held.assetIds.length ? held.assetIds.includes(assetId) : held.closed;
}
