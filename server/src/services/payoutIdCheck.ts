import Stripe from 'stripe';
import type { PayoutIdCheck } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import { ADULT_AGE, ageOn, isPossibleBirthDate, todayIn } from '../utils/age';
import { SUPPORT_EMAIL } from './ageCheck';
import { closedCreatorIds } from './closedAccounts';
import { alertOwners } from './ownerAlerts';
import { stripeId } from './stripeShapes';

// ─── ID check before a creator is paid ────────────────────────────────────
//
// Stripe Identity compares a government ID with a selfie. We keep only how it
// went (model PayoutIdCheck). The link to Stripe is single use: never store or
// log it. How a check went is always read fresh from Stripe, so late, repeated
// or missing webhooks make no difference.

type Session = Stripe.Identity.VerificationSession;
type Db = Pick<typeof prisma, 'payoutIdCheck' | 'payoutIdMonth'>;

/** The one place that decides whether creators are asked for ID. */
export const payoutIdCheckOn = () => env.PAYOUT_ID_CHECK_ENABLED === 'true' && !!env.STRIPE_SECRET_KEY;

const connect = (key: string) => new Stripe(key, { apiVersion: '2025-03-31.basil' as any, timeout: 15_000, maxNetworkRetries: 1 });
let client: Stripe | undefined;
const sessions = () => (client ??= connect(env.STRIPE_SECRET_KEY!)).identity.verificationSessions;

/** An owner's word counts over a refusal they had seen, not over one that came in after it. */
const byHand = (row: PayoutIdCheck) => !!row.approvedAt && (row.state !== 'refused' || row.approvedAt >= row.checkedAt!);
const passed = (row: PayoutIdCheck | null) => !!row && (row.state === 'verified' || byHand(row));
/** Stripe has given its final answer. Being marked by hand is not one: Stripe may still say they are too young. */
const settled = (row: PayoutIdCheck) => row.state === 'verified' || row.state === 'refused';
const outOfTries = (row: PayoutIdCheck) => !row.attemptOpen && row.attempts >= env.PAYOUT_ID_CHECK_MAX_TRIES;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const find = (creatorId: string, db: Db = prisma) => db.payoutIdCheck.findUnique({ where: { creatorId } });
const busy = () => new AppError(503, 'That was busy for a moment. Please try again.').withCode('BUSY');
const TRIES = 5;

// ─── What the creator sees ────────────────────────────────────────────────

export interface IdCheckView {
  /**
   * needed      never started
   * open        sent to Stripe, not finished there
   * processing  Stripe is looking
   * failed      it did not work, and they may try again
   * no_tries    it did not work, and there are no tries left
   * full        this month's limit for everyone is reached
   * refused     too young: the ID says under 18, or Stripe turned them away for their age
   * passed      they can be paid
   */
  state: 'needed' | 'open' | 'processing' | 'failed' | 'no_tries' | 'full' | 'refused' | 'passed';
  reason: string | null;
  triesLeft: number;
}

async function view(row: PayoutIdCheck | null, db: Db = prisma): Promise<IdCheckView> {
  const triesLeft = Math.max(0, env.PAYOUT_ID_CHECK_MAX_TRIES - (row?.attempts ?? 0)) + (row?.attemptOpen ? 1 : 0);
  const as = (state: IdCheckView['state']) => ({ state, reason: row?.reason ?? null, triesLeft });
  if (passed(row)) return as('passed');
  if (row?.state === 'refused') return as('refused');
  if (row?.state === 'processing') return as('processing');
  if (triesLeft === 0) return as('no_tries');
  if (row?.month !== thisMonth()) {
    const month = await db.payoutIdMonth.findUnique({ where: { month: thisMonth() } });
    if ((month?.people ?? 0) >= env.PAYOUT_ID_CHECK_MONTHLY_MAX) return as('full');
  }
  if (row?.reason) return as('failed');
  return as(row?.sessionId && row.state === 'requires_input' ? 'open' : 'needed');
}

export const idCheckView = async (creatorId: string) => view(await find(creatorId));

/** Throws unless this creator may be paid. An app from before the check existed shows the message as it is. */
export async function assertIdChecked(creatorId: string, db: Db = prisma): Promise<void> {
  const row = await find(creatorId, db);
  if (passed(row)) return;
  const { state } = await view(row, db);
  const help = `write to ${SUPPORT_EMAIL}`;
  const message = {
    refused: `You need to be 18 or over to be paid. If your ID was read wrong, ${help}.`,
    no_tries: `Your ID check didn't go through. It may not be your fault. Please ${help} and a person will help.`,
    full: `We can't start more ID checks this month. It's not about you. Please ${help} and a person will help.`,
    processing: 'Stripe is still checking your ID. Try again in a few minutes.',
  }[state as string] ?? 'We check your ID once before we pay you. Close the app, open it again and come back here to do it.';
  throw new AppError(403, message).withCode('ID_CHECK_NEEDED');
}

// ─── Reading it from Stripe ───────────────────────────────────────────────

/** Saves only if nobody else changed the row since it was read. Null = read it again. */
async function change(row: PayoutIdCheck, data: Partial<PayoutIdCheck>, db: Db = prisma): Promise<PayoutIdCheck | null> {
  const next = { ...data, version: row.version + 1 };
  const { count } = await db.payoutIdCheck.updateMany({ where: { creatorId: row.creatorId, version: row.version }, data: next });
  return count ? { ...row, ...next } : null;
}

/** Worth another go later: no answer, too many requests, or trouble at Stripe. */
const mayPass = (err: any) => !err?.statusCode || err.statusCode === 429 || err.statusCode >= 500;
const said = (err: any) => `${err?.type ?? 'error'}${err?.code ? ` ${err.code}` : ''}`;

/** Whether the ID is an adult's. Null = not read by us. The date stays inside this function. */
async function isAdultOnId(sessionId: string): Promise<boolean | null> {
  if (!env.STRIPE_IDENTITY_KEY) return null;
  try {
    const { verified_outputs: outputs } = await connect(env.STRIPE_IDENTITY_KEY)
      .identity.verificationSessions.retrieve(sessionId, { expand: ['verified_outputs.dob'] });
    const { year, month, day } = outputs?.dob ?? {};
    if (year && month && day) {
      const birth = { year, month, day };
      if (isPossibleBirthDate(birth, todayIn())) return ageOn(birth, todayIn()) >= ADULT_AGE;
    }
    logger.warn('Payout ID check: Stripe did not give an age, so its own age rule was relied on');
  } catch (err: any) {
    if (mayPass(err)) throw err;
    logger.error(`Payout ID check: the age could not be read (${said(err)}). Check STRIPE_IDENTITY_KEY.`);
  }
  return null;
}

/** Stripe gives these before anything was handed in. */
const WITHOUT_RESULT = ['abandoned', 'consent_declined', 'device_not_supported'];

async function outcome(row: PayoutIdCheck, session: Session | null): Promise<Partial<PayoutIdCheck>> {
  if (!session) return { state: 'canceled' }; // Stripe does not know it, for example after the keys changed
  const reportId = stripeId(session.last_verification_report);
  const counted = reportId && reportId !== row.reportId
    // A result nobody asked for came from an old link. It costs the same, so it counts.
    ? { reportId, attemptOpen: false, attempts: row.attempts + (row.attemptOpen ? 0 : 1) }
    : {};
  const code = session.last_error?.code ?? null;
  // Erased at Stripe before we saw how it went: there is nothing left to go by.
  if (session.redaction) return { ...counted, state: 'canceled' };
  if (session.status === 'verified') {
    const adult = await isAdultOnId(session.id);
    return {
      ...counted, checkedAt: new Date(), ageRead: adult !== null,
      ...(adult === false ? { state: 'refused', reason: 'under_18' } : { state: 'verified', reason: null }),
    };
  }
  // Stripe itself turns away people under the age of majority.
  if (code === 'under_supported_age') return { ...counted, state: 'refused', reason: code, checkedAt: new Date() };
  if (session.status === 'canceled') return { ...counted, state: 'canceled', reason: code ?? row.reason };
  // Leaving halfway is not a result. And while a new try is open, Stripe still names what was wrong with the last one.
  const old = row.attemptOpen && !!row.reportId && !('reportId' in counted) && !WITHOUT_RESULT.includes(code!);
  return { ...counted, state: session.status, reason: session.status === 'processing' || code === 'abandoned' || old ? null : code };
}

/** Brings the row up to date with Stripe. `session` is Stripe's answer, or null when there was nothing to ask. */
async function recheck(creatorId: string): Promise<{ row: PayoutIdCheck | null; session: Session | null }> {
  for (let i = 0; i < TRIES; i++) {
    const row = await find(creatorId);
    if (!row?.sessionId || settled(row)) return { row, session: null };
    const session: Session | null = await sessions().retrieve(row.sessionId).catch((err) => {
      if (err?.code === 'resource_missing') return null;
      throw err;
    });
    const data = await outcome(row, session);
    const same = Object.entries(data).every(([k, v]) => row[k as keyof PayoutIdCheck] === v);
    const next = same ? row : await change(row, data);
    if (!next) continue; // someone else was faster: ask Stripe again, so the older answer never wins
    if (next.state === 'refused' && !next.ownersToldAt) await tellOwnersRefused(next);
    // No more tries, no need for one, or the account is closed: close it, so an old link can't start another paid check.
    if (session?.status === 'requires_input'
      && (next.state === 'refused' || passed(next) || outOfTries(next) || (await closedCreatorIds()).has(creatorId))) await close(session.id);
    return { row: next, session };
  }
  throw busy();
}

async function close(sessionId: string): Promise<void> {
  await sessions().cancel(sessionId).catch((err) => logger.warn(`Payout ID check: ${sessionId} not closed (${said(err)})`));
}

/** Noted only once the alert is saved. Until then sweepIdChecks tries again. */
async function tellOwnersRefused({ creatorId, reason, approvedAt }: PayoutIdCheck): Promise<void> {
  const creator = await prisma.creatorProfile.findUnique({
    where: { id: creatorId },
    select: { user: { select: { id: true, username: true, displayName: true, deletedAt: true } } },
  });
  if (!creator || creator.user.deletedAt) return;
  const { id, username, displayName } = creator.user;
  const closed = (await closedCreatorIds()).has(creatorId);
  const why = reason === 'under_18' ? `Stripe's ID check says @${username} is under 18` : `Stripe turned @${username} away because of their age`;
  const told = await alertOwners({
    type: 'owner_age',
    title: `${displayName} was refused a payout`,
    body: `${why}, so they can't ask for a payout. ${approvedAt ? 'They had been marked as checked by hand before this came in, so look at any payout that is waiting. ' : ''}${closed ? 'Their account was already closed because of their birthday.' : 'Nothing else about their account has changed. Decide what to do next under Users.'}`,
    path: `/admin/users?search=${encodeURIComponent(username)}`,
    action: 'Open Users',
    aboutUserId: id,
  });
  if (told) await prisma.payoutIdCheck.updateMany({ where: { creatorId }, data: { ownersToldAt: new Date() } });
}

/**
 * Every hour: what a lost webhook or a restart left undone. Erases checks of
 * deleted accounts, tells the owners about a refusal they never heard of, and
 * reads checks nobody came back for.
 */
export async function sweepIdChecks(): Promise<void> {
  await eraseIdChecksOfDeleted();
  if (!payoutIdCheckOn()) return;
  const gone = (err: any) => logger.warn(`Payout ID check not swept (${said(err)})`);
  const untold = await prisma.payoutIdCheck.findMany({
    // Not the ones being told right now.
    where: { state: 'refused', ownersToldAt: null, checkedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
    orderBy: { checkedAt: 'desc' }, take: 50,
  });
  for (const row of untold) await tellOwnersRefused(row).catch(gone);
  const waiting = await prisma.payoutIdCheck.findMany({
    where: { sessionId: { not: null }, OR: [{ state: 'processing' }, { state: 'requires_input', approvedAt: { not: null } }] },
    orderBy: { updatedAt: 'desc' }, take: 50, select: { creatorId: true },
  });
  for (const { creatorId } of waiting) await recheck(creatorId).catch(gone);
}

/** How it stands now. Stripe not answering is no reason to show an error: the last known state is shown. */
export async function refreshIdCheck(creatorId: string): Promise<IdCheckView> {
  try {
    return await view((await recheck(creatorId)).row);
  } catch (err: any) {
    logger.warn(`Payout ID check of ${creatorId} not refreshed (${said(err)})`);
    return idCheckView(creatorId);
  }
}

/** Runs inside the one Stripe webhook. The event only says which session to look at. */
export async function handleIdCheckEvent(event: Stripe.Event): Promise<'processed' | 'ignored'> {
  const { id } = event.data.object as Session;
  const row = await prisma.payoutIdCheck.findUnique({ where: { sessionId: id } });
  if (!row) return 'ignored';
  if (await isDeleted(row.creatorId)) await eraseIdCheck(row.creatorId);
  else if (!payoutIdCheckOn()) return 'ignored'; // read again when it is switched back on
  else await recheck(row.creatorId).catch((err) => { throw err instanceof AppError ? err : new Error(said(err)); });
  return 'processed';
}

// ─── Sending someone to Stripe ────────────────────────────────────────────

/**
 * Takes a try and this person's place in the month, before anything can cost
 * money. Opening the link again before a result is the same try. Null = a
 * limit is reached.
 */
async function takeTry(creatorId: string): Promise<PayoutIdCheck | null> {
  const month = thisMonth();
  const full = new Error('full');
  const changed = new Error('changed');
  for (let i = 0; i < TRIES; i++) {
    const row = await find(creatorId);
    if (!row || settled(row) || passed(row) || outOfTries(row)) return null;
    if (row.attemptOpen && row.month === month) return row;
    try {
      return await prisma.$transaction(async (tx) => {
        const next = await change(row, { month, ...(row.attemptOpen ? {} : { attemptOpen: true, attempts: row.attempts + 1, reason: null }) }, tx);
        if (!next) throw changed;
        if (row.month !== month) {
          await tx.payoutIdMonth.createMany({ data: [{ month }], skipDuplicates: true });
          // The check and the count are one statement, so two at once can't both take the last place.
          const place = await tx.payoutIdMonth.updateMany({
            where: { month, people: { lt: env.PAYOUT_ID_CHECK_MONTHLY_MAX } },
            data: { people: { increment: 1 } },
          });
          if (!place.count) throw full;
        }
        return next;
      });
    } catch (err) {
      if (err === full) return null;
      if (err !== changed) throw err;
    }
  }
  throw busy();
}

const notOpened = (err: any) => {
  if (err instanceof AppError) return err;
  logger.error(`Payout ID check could not be opened: ${said(err)} ${err?.statusCode && err.statusCode !== 401 ? err.message : ''}`.trim());
  return new AppError(503, "The ID check didn't open. Your money is safe. Try again in a few minutes.");
};

/** Answers with a link to Stripe, or without one when there is nothing for them to do there. */
export async function startIdCheck(creatorId: string): Promise<{ idCheck: IdCheckView; url?: string }> {
  await prisma.payoutIdCheck.createMany({ data: [{ creatorId }], skipDuplicates: true });
  try {
    const { row: before, session } = await recheck(creatorId);
    const row = before && !settled(before) && !passed(before) && before.state !== 'processing' ? await takeTry(creatorId) : null;
    if (!row) return { idCheck: await idCheckView(creatorId) };
    if (row.sessionId !== before!.sessionId) return startIdCheck(creatorId); // another tap got here first: use its session
    const url = session?.status === 'requires_input' && !session.redaction ? session.url : await newSession(row, session);
    if (!url) throw new Error('no link');
    return { idCheck: await idCheckView(creatorId), url };
  } catch (err) {
    throw notOpened(err);
  }
}

async function newSession(row: PayoutIdCheck, old: Session | null): Promise<string | null> {
  if (row.sessionId) {
    // It can't be used again, and once it is replaced we would forget to erase it.
    if (old && !old.redaction) await sessions().redact(old.id);
    const next = await change(row, { sessionId: null, state: 'new', sessionNo: row.sessionNo + 1 });
    if (!next) throw busy();
    row = next;
  }
  const { creatorId, sessionNo } = row;
  const made = await sessions().create({
    type: 'document',
    options: { document: { require_live_capture: true, require_matching_selfie: true } },
    client_reference_id: creatorId,
    metadata: { kind: 'payout_id_check' },
    return_url: `${env.CLIENT_URL}/payment/id-check`,
  }, { idempotencyKey: `payout_id_${creatorId}_${sessionNo}` }).catch(async (err) => {
    // Stripe repeats a refusal for a day when it gets the same key, so the next go needs a new one.
    if (err?.statusCode && err.statusCode !== 409 && err.statusCode !== 429) await refusedByStripe(row, err.statusCode < 500);
    throw err;
  });
  // Two taps at once get the same session from Stripe, and either may save it.
  const { count } = await prisma.payoutIdCheck.updateMany({
    where: { creatorId, sessionNo, OR: [{ sessionId: null }, { sessionId: made.id }] },
    data: { sessionId: made.id, state: 'requires_input', reason: null, version: { increment: 1 } },
  });
  if (!count) {
    await close(made.id);
    throw busy();
  }
  return made.url;
}

/**
 * No session was made. When Stripe said a clear no, nothing was opened and
 * nothing can cost money, so the place in the month goes to someone else.
 * Not for a person with a result already: that one was paid for.
 */
async function refusedByStripe({ creatorId, sessionNo, month, reportId }: PayoutIdCheck, clearNo: boolean): Promise<void> {
  const giveBack = clearNo && !reportId && !!month;
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.payoutIdCheck.updateMany({
      where: { creatorId, sessionNo, sessionId: null },
      data: { sessionNo: sessionNo + 1, version: { increment: 1 }, ...(giveBack ? { month: null } : {}) },
    });
    // Of several taps at once, only the first one through here gives it back.
    if (count && giveBack) await tx.payoutIdMonth.updateMany({ where: { month, people: { gt: 0 } }, data: { people: { decrement: 1 } } });
  });
}

// ─── The owner ────────────────────────────────────────────────────────────

export interface IdCheckForOwner {
  /** under_18: we read it on the ID. age_refused: Stripe turned them away for their age and did not say more. */
  status: 'checked' | 'by_hand' | 'under_18' | 'age_refused' | 'not_checked';
  at: Date | null;
  /** Username of the owner who marked them checked. */
  by: string | null;
  /** False when only Stripe looked at the age. */
  ageRead: boolean;
}

export async function idChecksForOwner(creatorIds: string[]): Promise<Map<string, IdCheckForOwner>> {
  const rows = await prisma.payoutIdCheck.findMany({ where: { creatorId: { in: creatorIds } } });
  const owners = await prisma.user.findMany({
    where: { id: { in: rows.flatMap((r) => r.approvedById ?? []) } },
    select: { id: true, username: true },
  });
  return new Map(creatorIds.map((id) => {
    const row = rows.find((r) => r.creatorId === id);
    const hand = !!row && byHand(row);
    return [id, {
      status: hand ? 'by_hand' : row?.state === 'verified' ? 'checked'
        : row?.state === 'refused' ? (row.reason === 'under_18' ? 'under_18' : 'age_refused') : 'not_checked',
      at: (hand ? row.approvedAt : row?.checkedAt) ?? null,
      by: (hand && owners.find((o) => o.id === row.approvedById)?.username) || null,
      ageRead: !!row?.ageRead,
    }];
  }));
}

/** For someone who can't or won't use a face check. `sure` = the owner was told about the refusal for their age. */
export async function approveByHand(creatorId: string, ownerId: string, sure: boolean): Promise<void> {
  await prisma.payoutIdCheck.createMany({ data: [{ creatorId }], skipDuplicates: true });
  // Stripe may have an answer that has not reached us. Its being slow or down must not stop the owner.
  await Promise.race([
    recheck(creatorId).catch((err) => logger.warn(`Payout ID check of ${creatorId} not read before it was marked by hand (${said(err)})`)),
    new Promise((done) => setTimeout(done, 5000)),
  ]);
  for (let i = 0; i < TRIES; i++) {
    const row = await find(creatorId);
    if (!row) break;
    if (passed(row)) return;
    const refused = row.state === 'refused';
    if (refused && !sure) {
      throw new AppError(409, row.reason === 'under_18' ? "Stripe's ID check says this person is under 18." : 'Stripe turned this person away because of their age.')
        .withCode('ID_AGE_REFUSED');
    }
    const now = new Date();
    if (!(await change(row, { approvedById: ownerId, approvedAt: now, ...(refused ? { ownersToldAt: now } : {}) }))) continue;
    logger.info(`Payout ID check of ${creatorId} marked by hand by owner ${ownerId}`);
    // Nobody should pay for a check that is no longer needed.
    if (row.sessionId && row.state === 'requires_input') await close(row.sessionId);
    return;
  }
  throw busy();
}

// ─── Closed and deleted accounts ──────────────────────────────────────────

/**
 * A closed account's link to Stripe stops working, so nobody under 18 is asked
 * for an ID and a selfie. What is known stays, and an unused try is not lost if
 * the account opens again. Never throws: the hourly check of closed accounts
 * asks again. Works with the check switched off too, for a link from before.
 */
export async function stopIdCheck(creatorId: string): Promise<void> {
  try {
    const row = await find(creatorId);
    if (env.STRIPE_SECRET_KEY && row?.sessionId && (row.state === 'requires_input' || row.state === 'processing')) await recheck(creatorId);
  } catch (err: any) {
    logger.warn(`Payout ID check of ${creatorId} not stopped yet (${said(err)})`);
  }
}

async function isDeleted(creatorId: string): Promise<boolean> {
  const creator = await prisma.creatorProfile.findUnique({ where: { id: creatorId }, select: { user: { select: { deletedAt: true } } } });
  return !creator || !!creator.user.deletedAt;
}

/**
 * Asks Stripe to erase what it collected, which also closes an unfinished
 * check. Never throws. While Stripe is down, or still looking at the ID, the
 * row stays and eraseIdChecksOfDeleted tries again. Works with the check
 * switched off too: what was collected before still has to go.
 */
export async function eraseIdCheck(creatorId: string): Promise<void> {
  try {
    const row = await find(creatorId);
    if (!row) return;
    if (row.sessionId) {
      if (!env.STRIPE_SECRET_KEY) return;
      const { redaction } = await sessions().retrieve(row.sessionId);
      if (!redaction) await sessions().redact(row.sessionId);
    }
  } catch (err: any) {
    if (err?.code !== 'resource_missing') {
      logger.warn(`Payout ID check of ${creatorId} not erased yet (${said(err)})`);
      return;
    }
  }
  try {
    // A payout they asked for may still have to be sent, so its owner needs the result.
    if (await prisma.payoutRequest.count({ where: { creatorId } })) {
      await prisma.payoutIdCheck.updateMany({ where: { creatorId }, data: { sessionId: null, reportId: null, version: { increment: 1 } } });
    } else await prisma.payoutIdCheck.deleteMany({ where: { creatorId } });
  } catch (err: any) {
    logger.warn(`Payout ID check of ${creatorId} not removed yet (${said(err)})`);
  }
}

export async function eraseIdChecksOfDeleted(): Promise<void> {
  const rows = await prisma.$queryRaw<{ creatorId: string }[]>`
    SELECT i."creatorId" FROM "PayoutIdCheck" i
    LEFT JOIN "CreatorProfile" c ON c."id" = i."creatorId"
    LEFT JOIN "User" u ON u."id" = c."userId"
    WHERE i."sessionId" IS NOT NULL AND (u."id" IS NULL OR u."deletedAt" IS NOT NULL)
    LIMIT 50`;
  for (const { creatorId } of rows) await eraseIdCheck(creatorId);
}
