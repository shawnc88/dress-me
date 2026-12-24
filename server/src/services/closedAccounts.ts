import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { SUPPORT_EMAIL, ageStatus, under18UserIds } from './ageCheck';

// The one rule about closed accounts: Be With Me is 18 and over, so a birth date
// under 18, the person's own answer or an owner's correction, closes the account.
// Only a date does: never a guess, a report or a look.
//
// Nothing is stored. It is worked out from the date, so a corrected date or an
// eighteenth birthday opens the account again by itself with everything in it.
// To everyone else the account is simply not there. Never tell them why.
//
// Every request asks this, so the answer is one short list kept in memory and
// read again from the database every few seconds. After a restart it is read
// before the first request is let through.

/** The team's own account. It and owners are never closed: that would lock out the people who reopen accounts. */
export const HOUSE_USERNAME = 'bewithme';

export const isStaff = (user: { role: string; username: string }) => user.role === 'ADMIN' || user.username === HOUSE_USERNAME;

/** Nobody's id: no username, and no id we make, looks like this. */
export const NOBODY = 'no-such-id';

/** How long another server, or an eighteenth birthday, can take to be noticed. A change made here counts at once. */
const FRESH_MS = 15_000;
/** While the database can't be read, wait this long before asking it again. */
const RETRY_MS = 2_000;
/** Longer than any sign-in lasts. */
const DELETED_MS = 30 * 24 * 60 * 60 * 1000;
const CHUNK = 5_000;

interface Closed {
  userIds: Set<string>;
  creatorIds: Set<string>;
  usernames: Set<string>;
  /** Deleted a short while ago. Their old sign-ins must not start working again once the birth date is gone. */
  deleted: Set<string>;
}

let known: Closed | null = null;
let freshUntil = 0;
let changes = 0;
let reading: Promise<Closed> | null = null;

async function read(): Promise<Closed> {
  const [ids, deleted] = await Promise.all([
    under18UserIds(),
    prisma.user.findMany({ where: { deletedAt: { gte: new Date(Date.now() - DELETED_MS) } }, select: { id: true } }),
  ]);
  const found: Closed = { userIds: new Set(), creatorIds: new Set(), usernames: new Set(), deleted: new Set(deleted.map((u) => u.id)) };
  for (let i = 0; i < ids.length; i += CHUNK) {
    const people = await prisma.user.findMany({
      where: { id: { in: ids.slice(i, i + CHUNK) }, deletedAt: null },
      select: { id: true, username: true, role: true, creatorProfile: { select: { id: true } } },
    });
    for (const p of people) {
      if (isStaff(p)) continue;
      found.userIds.add(p.id);
      found.usernames.add(p.username);
      if (p.creatorProfile) found.creatorIds.add(p.creatorProfile.id);
    }
  }
  return found;
}

/**
 * Everyone whose account is closed. When the database can't be read, the last
 * list stands, however old: nobody closed gets in and nobody else is shut out.
 * With no list at all, right after a start, it throws, and nobody gets in yet.
 */
export async function closedAccounts(): Promise<Closed> {
  while (!known || Date.now() >= freshUntil) {
    const at = changes;
    reading ??= read().finally(() => { reading = null; });
    try {
      const found = await reading;
      if (at !== changes) continue; // somebody's date changed while this was being read
      known = found;
      freshUntil = Date.now() + FRESH_MS;
    } catch (err) {
      if (!known) throw err;
      freshUntil = Date.now() + RETRY_MS;
    }
  }
  return known;
}

/** Call after a birth date is saved or an account is deleted, so that the very next request is right. */
export function closedAccountsChanged(): void {
  changes++;
  freshUntil = 0;
  reading = null;
}

export const isClosed = async (userId: string): Promise<boolean> => (await closedAccounts()).userIds.has(userId);

export const closedUserIds = async (): Promise<Set<string>> => (await closedAccounts()).userIds;

export const closedCreatorIds = async (): Promise<Set<string>> => (await closedAccounts()).creatorIds;

/** What the person themselves is told. An older app shows it as it is. */
export const accountClosed = (details?: Record<string, unknown>) =>
  new AppError(403, `This account is closed because Be With Me is for people 18 and over. If your birth date was wrong, write to ${SUPPORT_EMAIL}.`)
    .withCode('ACCOUNT_CLOSED', details);

/** Whether this person exists as far as the reader is concerned. Owners still see closed accounts, marked closed. */
export async function isThere(viewer: { userId: string; role?: string } | undefined, userId: string): Promise<boolean> {
  return viewer?.role === 'ADMIN' || !(await isClosed(userId));
}

/** The same question asked of the database itself, for the moment money moves. */
export async function isClosedNow(userId: string, db: Pick<typeof prisma, 'ageCheck' | 'user'>): Promise<boolean> {
  if ((await ageStatus(userId, db)) !== 'under_18') return false;
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true, username: true } });
  return !!user && !isStaff(user);
}

type Shown = { id: string; username: string; displayName: string; avatarUrl: string | null };

/**
 * For the few lists that must keep a line about somebody, such as gifts
 * received: returns a function that makes a closed account read like a deleted one.
 */
export async function closedAsDeleted(): Promise<<P extends Shown>(person: P) => P> {
  const closed = await closedUserIds();
  return (p) => (closed.has(p.id) ? { ...p, id: NOBODY, username: 'deleted_user', displayName: 'Deleted user', avatarUrl: null } : p);
}
