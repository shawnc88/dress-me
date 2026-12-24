import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { CREATOR_PAYOUT_RATE } from '../utils/revenue';
import { stopRenewals } from './accountRemoval';
import { alertOwners } from './ownerAlerts';
import { createNotification } from './notifications';
import { stopIdCheck } from './payoutIdCheck';

// What follows when an account closes (see closedAccounts for who is closed).
// Every part can be done twice without harm, because the hourly check in
// birthDate does them all again for whatever was missed.

/** Every open app and tab of theirs is signed out. Their next request is refused anyway. */
export async function signOutEverywhere(userId: string): Promise<void> {
  await prisma.viewerSession.updateMany({ where: { userId, isActive: true }, data: { isActive: false } });
  try {
    const { io } = await import('../index');
    io.to(`user:${userId}`).emit('account:closed', {});
    io.in(`user:${userId}`).disconnectSockets(true);
    // Sockets for guests on camera are in no room of their own.
    for (const s of io.of('/suite').sockets.values()) if ((s as any).user?.userId === userId) s.disconnect(true);
  } catch { /* no sockets here: nothing to close */ }
}

const REMIND_MS = 25 * 24 * 60 * 60 * 1000;

/** Fans who pay through Apple are the only ones who can stop it, so they are told once a month while it runs. */
async function tellAppleFans(userIds: string[], creatorId: string): Promise<void> {
  const told = new Set((await prisma.notification.findMany({
    where: {
      userId: { in: userIds }, type: 'membership_check', data: { path: ['creatorId'], equals: creatorId },
      createdAt: { gt: new Date(Date.now() - REMIND_MS) },
    },
    select: { userId: true },
  })).map((n) => n.userId));
  for (const userId of userIds.filter((id) => !told.has(id))) {
    await createNotification({
      userId, type: 'membership_check', title: 'Check your memberships',
      body: "One of them can't be used right now, and Apple still charges you for it. To stop it, open iPhone Settings, tap your name, then Subscriptions.",
      data: { creatorId },
    });
  }
}

const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

/** Stop what renews, leave every balance alone, and tell the owners once what there is to decide. */
export async function settleClosed(userId: string): Promise<void> {
  const [user, answer] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, threadBalance: true, creatorProfile: { select: { id: true, threadBalance: true } } },
    }),
    prisma.ageCheck.findUnique({ where: { userId }, select: { createdAt: true, correctedAt: true, correctedById: true } }),
  ]);
  if (!user || !answer) return;
  const creator = user.creatorProfile;
  if (creator) await stopIdCheck(creator.id);
  const { stopped, failed } = await stopRenewals(userId, creator?.id);
  const [ownApple, ownApplePlus, appleFans, pending] = await Promise.all([
    prisma.fanSubscription.count({ where: { userId, provider: 'APPLE_IAP', status: 'ACTIVE', cancelAtPeriodEnd: false } }),
    prisma.subscription.count({ where: { userId, provider: 'APPLE_IAP', status: 'ACTIVE', cancelAtPeriodEnd: false } }),
    creator
      ? prisma.fanSubscription.findMany({
          where: { creatorId: creator.id, provider: 'APPLE_IAP', status: 'ACTIVE', cancelAtPeriodEnd: false }, select: { userId: true },
        })
      : [],
    creator
      ? prisma.payoutRequest.aggregate({ where: { creatorId: creator.id, status: 'PENDING' }, _sum: { amountCents: true } })
      : null,
  ]);
  if (creator && appleFans.length) await tellAppleFans(appleFans.map((f) => f.userId), creator.id);

  const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const earned = creator?.threadBalance ?? 0;
  const owed = pending?._sum.amountCents ?? 0;
  const money = [
    ...(earned > 0 ? [`They have earned ${earned} Threads (${dollars((earned / CREATOR_PAYOUT_RATE) * 100)}) that were not paid out.`] : []),
    ...(owed > 0 ? [`A payout of ${dollars(owed)} is waiting under Payouts.`] : []),
    ...(user.threadBalance > 0 ? [`They have ${user.threadBalance} Threads to spend.`] : []),
  ];
  const renewals = [
    ...(stopped > 0 ? [`${stopped} card ${stopped === 1 ? 'membership' : 'memberships'} will not renew.`] : []),
    ...(failed > 0 ? [`${failed} card ${failed === 1 ? 'membership' : 'memberships'} could not be stopped yet. We try again every hour; check Stripe.`] : []),
    ...(ownApple + ownApplePlus > 0 ? ['They still pay for a membership through Apple. Only they can cancel it.'] : []),
    ...(appleFans.length ? [`${people(appleFans.length)} still ${appleFans.length === 1 ? 'pays' : 'pay'} for their membership through Apple. We told them how to cancel.`] : []),
  ];
  const since = answer.correctedAt ?? answer.createdAt;
  await alertOwners({
    type: 'owner_closed',
    title: `${user.displayName}'s account was closed`,
    body: [
      answer.correctedAt ? `An owner changed the birthday of @${user.username} to under 18.` : `@${user.username} said they are under 18.`,
      'To open the account again, correct the birthday under Users.',
      money.length ? `There is money to decide on: ${money.join(' ')} Nothing was moved or refunded.` : 'No money is waiting.',
      ...renewals,
    ].join(' '),
    path: `/admin/users?search=${encodeURIComponent(user.username)}`,
    action: 'Open Users',
    aboutUserId: userId,
    onceWithinMs: Date.now() - since.getTime(),
  });
  logger.info(`Account ${userId} is closed: ${stopped} renewals stopped, ${failed} not stopped`);
}
