import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { sendDirectMessage } from './directMessages';
import { HOUSE_USERNAME, isClosed } from './closedAccounts';

/**
 * The first message every new account gets, sent from the house account
 * (@bewithme). Viewers get a short hello; creators get how the app works and
 * how to bring their own followers over. A viewer who becomes a creator later
 * gets the creator message then. Each is sent once per person.
 */

export const OFFICIAL_USERNAME = HOUSE_USERNAME;
const SIGNUP_DELAY_MS = 3 * 60 * 1000;
const SWEEP_WINDOW_DAYS = 30;

const inFlight = new Set<string>();

function viewerMessage(name: string) {
  return [
    `Hey ${name}, welcome to Be With Me. Glad you're here.`,
    `Follow the creators you like and you'll get an alert when they go live. You can chat, send gifts, and join a creator's membership to support them.`,
    `Want to go live yourself? Any account can become a creator for free.`,
    `The Be With Me team`,
  ].join('\n\n');
}

function creatorMessage(name: string, hasGoneLive: boolean) {
  const opening = hasGoneLive
    ? `Hey ${name}, welcome to Be With Me. We saw you already went live, and we're glad you're here. A few things that help a new room fill up:`
    : `Hey ${name}, welcome to Be With Me. Glad you're here. This is how it works:`;
  return [
    opening,
    [
      `1. Go live straight from your phone whenever you want.`,
      `2. Before you start, tap "Share my live" and post the link to your Instagram or TikTok story. New rooms fill from your link, so this is how you bring your followers over.`,
      `3. Post a short reel or two on your profile, so visitors have something to watch between lives.`,
      `4. Stay on for at least ten minutes. Rooms start quiet and build.`,
    ].join('\n'),
    `How you earn: fans can send gifts while you're live, and they can join your monthly membership.`,
    `The Be With Me team`,
  ].join('\n\n');
}

function firstName(displayName: string, username: string) {
  // Letters only, so an emoji-heavy display name still reads like a greeting.
  const word = (displayName || '').split(/\s+/)[0]?.replace(/[^\p{L}\p{N}'-]/gu, '') || '';
  return word || username;
}

/** Send whichever welcome this person is owed. Safe to call any number of times. */
export async function ensureWelcome(userId: string): Promise<'sent' | 'skipped'> {
  if (inFlight.has(userId)) return 'skipped';
  inFlight.add(userId);
  try {
    const [official, user] = await Promise.all([
      prisma.user.findUnique({ where: { username: OFFICIAL_USERNAME }, select: { id: true } }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true, username: true, displayName: true, email: true, role: true,
          creatorProfile: { select: { id: true } },
        },
      }),
    ]);
    if (!official || !user || user.id === official.id) return 'skipped';
    // Deleted and closed accounts and our own test and house accounts get nothing.
    if (user.username.startsWith('deleted_') || (await isClosed(user.id))) return 'skipped';
    if (/@(example\.com|bewithme\.live)$/i.test(user.email)) return 'skipped';

    const isCreator = user.role === 'CREATOR' && !!user.creatorProfile;
    const type = isCreator ? 'welcome_creator' : 'welcome';
    const already = await prisma.directMessage.findFirst({
      where: {
        senderId: official.id,
        type,
        conversation: { OR: [{ user1Id: user.id }, { user2Id: user.id }] },
      },
      select: { id: true },
    });
    if (already) return 'skipped';

    const name = firstName(user.displayName, user.username);
    let content: string;
    if (isCreator) {
      const lives = await prisma.stream.count({ where: { creatorId: user.creatorProfile!.id } });
      content = creatorMessage(name, lives > 0);
    } else {
      content = viewerMessage(name);
    }
    await sendDirectMessage({ senderId: official.id, recipientId: user.id, content, type });
    logger.info(`Welcome message (${type}) sent to @${user.username}`);
    return 'sent';
  } catch (err) {
    logger.error(`Welcome message failed for ${userId}: ${(err as Error).message}`);
    return 'skipped';
  } finally {
    inFlight.delete(userId);
  }
}

/**
 * A few minutes after sign-up or after becoming a creator, so someone signing
 * up as a creator gets the creator message and not both.
 */
export function scheduleWelcome(userId: string) {
  setTimeout(() => { ensureWelcome(userId).catch(() => {}); }, SIGNUP_DELAY_MS).unref();
}

/** Catch anyone recent who was missed (server restart, or joined before this existed). */
export async function sweepWelcomes(): Promise<void> {
  const since = new Date(Date.now() - SWEEP_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const recent = await prisma.user.findMany({
    // Not the last few minutes: those are still inside the sign-up delay.
    where: { createdAt: { gte: since, lte: new Date(Date.now() - SIGNUP_DELAY_MS) } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  let sent = 0;
  for (const u of recent) {
    if ((await ensureWelcome(u.id)) === 'sent') sent += 1;
  }
  if (sent) logger.info(`Welcome sweep: ${sent} message(s) sent`);
}
