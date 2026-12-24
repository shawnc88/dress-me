import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A birth date under 18 closes the account: told first, signed out everywhere,
// not there for anyone else, nobody charged again, nothing lost, and open again
// with a corrected date. Real routes, a migrated throwaway LOCAL Postgres only;
// Stripe, LiveKit, Mux, email and phones are stand-ins.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, {
  LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long', LIVEKIT_WS_URL: 'wss://livekit.test',
  STRIPE_SECRET_KEY: 'sk_test_x', PLUS_SALES_ENABLED: 'true',
});

const out = vi.hoisted(() => ({
  emits: [] as { room: string; event: string; data: any }[], cut: [] as string[], suite: new Map<string, any>(),
  emails: [] as string[], ending: [] as string[], canceled: [] as string[], stripeDown: false, checkouts: 0, listDown: false, removed: [] as string[], reads: 0,
  /** How a subscription stands at Stripe when that is not simply paid. */ at: {} as Record<string, string>, stopped: new Set<string>(),
}));
vi.mock('../../server/src/index', () => ({
  io: {
    to: (room: string) => ({ emit: (event: string, data: any) => { out.emits.push({ room, event, data }); } }),
    in: (room: string) => ({ disconnectSockets: () => { out.cut.push(room); } }),
    of: () => ({ sockets: out.suite, to: () => ({ emit: () => {} }), in: () => ({ disconnectSockets: () => {} }) }),
  },
}));
vi.mock('../../server/src/services/email', async (real) => ({
  ...(await real<object>()), sendModerationAlert: async () => {}, sendOwnerEmail: async (...a: unknown[]) => { out.emails.push(JSON.stringify(a)); },
}));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({ ...(await real<object>()), isMuxConfigured: () => false, isSigningConfigured: () => false }));
vi.mock('../../server/src/services/streaming/livekit', async (real) => ({
  ...(await real<object>()), createCallRoom: async () => {}, countRoomParticipants: async () => 2, deleteRoom: async () => {}, peopleInRoom: async () => [],
  removeFromRoom: async (_: string, id: string) => { out.removed.push(id); return true; }, stopEgress: async () => {},
}));
// The one question asked of the database about closed accounts.
vi.mock('../../server/src/services/ageCheck', async (real) => {
  const actual = await real<typeof import('../../server/src/services/ageCheck')>();
  return { ...actual, under18UserIds: async (...a: []) => { out.reads++; if (out.listDown) throw new Error('away'); return actual.under18UserIds(...a); } };
});
const { FakeStripe } = vi.hoisted(() => ({
  FakeStripe: class {
    subscriptions = {
      retrieve: async (id: string) => {
        if (out.stripeDown) throw new Error('away');
        if (out.at[id] === 'missing') throw Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
        return { id, status: out.at[id] ?? 'active', cancel_at_period_end: out.stopped.has(id) };
      },
      update: async (id: string, d: any) => { if (out.stripeDown) throw new Error('away'); if (d.cancel_at_period_end) { out.ending.push(id); out.stopped.add(id); } return {}; },
      cancel: async (id: string) => { if (out.stripeDown) throw new Error('away'); out.canceled.push(id); out.at[id] = 'canceled'; return {}; },
    };
    checkout = { sessions: { create: async () => { out.checkouts++; return { id: 'cs', url: 'https://pay.test' }; } } };
    prices = { list: async () => ({ data: [] }) };
  },
}));
vi.mock('../../server/node_modules/stripe/esm/stripe.esm.node.js', () => ({ default: FakeStripe }));

describe.skipIf(!isLocal)('closed accounts (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const bcrypt = load('bcryptjs');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { todayIn } = await import('../../server/src/utils/age');
  const { closedAccountsChanged, isClosed } = await import('../../server/src/services/closedAccounts');
  const { sweepClosedAccounts } = await import('../../server/src/services/birthDate');
  const push = await import('../../server/src/services/pushNotifications');
  const { setupChatSocket } = await import('../../server/src/services/streaming/chat');

  await import('../../server/src/index'); // the stand-in, loaded before several at once ask for it

  // Same order as server/src/index.ts.
  const MOUNTS = [
    ['auth', 'authRouter', '/auth'], ['users', 'userRouter', '/users'], ['streams', 'streamRouter', '/streams'], ['subscriptions', 'subscriptionRouter', '/subscriptions'],
    ['threads', 'threadRouter', '/threads'], ['giveaways', 'giveawayRouter', '/giveaways'], ['creators', 'creatorRouter', '/creators'],
    ['recommendations', 'recommendationRouter', '/recommendations'], ['raffle', 'raffleRouter', '/raffle'], ['posts', 'postRouter', '/posts'], ['feed', 'feedRouter', '/feed'],
    ['moderation', 'moderationRouter', '/moderation'], ['viral', 'viralRouter', '/viral'], ['notifications', 'notificationRouter', '/notifications'], ['admin', 'adminRouter', '/admin'],
    ['engagement', 'engagementRouter', '/engagement'], ['growth', 'growthRouter', '/growth'], ['stories', 'storyRouter', '/stories'], ['reels', 'reelRouter', '/reels'],
    ['search', 'searchRouter', '/search'], ['personalizedFeed', 'personalizedFeedRouter', '/feed'], ['creatorGrowth', 'creatorGrowthRouter', '/creators/growth'],
    ['messages', 'messageRouter', '/messages'], ['creatorTiers', 'creatorTierRouter', '/creator-tiers'], ['monetization', 'monetizationRouter', '/monetization'],
    ['notes', 'noteRouter', '/notes'], ['fanClub', 'fanClubRouter', '/fan-club'], ['calls', 'callRouter', '/calls'], ['age', 'ageRouter', '/age'],
    ['fanSubscriptions', 'fanSubscriptionRouter', '/fan-subscriptions'], ['plus', 'plusRouter', '/plus'], ['memberships', 'membershipRouter', '/memberships'],
    ['pools', 'poolRouter', '/pools'], ['replays', 'replayRouter', '/replays'], ['suite', 'suiteRouter', '/streams'], ['pins', 'pinRouter', '/streams'], ['replays', 'streamReplayRouter', '/streams'],
  ] as const;
  const routes = await Promise.all(MOUNTS.map(async ([file, name, at]) => [at, ((await import(`../../server/src/routes/${file}.ts`)) as any)[name]] as const));

  let server: any;
  let n = 0;
  const run = String(Date.now()).replace(/\d/g, (d) => 'bcdfghjkmp'[+d]);
  const roles = new Map<string, string>();
  const newUser = async (data: any = {}) => {
    const id = `ca${run}x${'bcdfghjkmp'[Math.floor(++n / 10) % 10]}${'bcdfghjkmp'[n % 10]}`;
    roles.set(id, data.role ?? 'VIEWER');
    await prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: `Name ${id}`, passwordHash: 'x', avatarUrl: `https://x.test/${id}.jpg`, ...data } });
    return id;
  };
  const newCreator = async (data: object = {}) => {
    const userId = await newUser({ role: 'CREATOR' });
    return { userId, id: (await prisma.creatorProfile.create({ data: { userId, isOnboarded: true, category: 'music', totalEarnings: 9_000_000 + n, ...data } })).id };
  };
  const token = (as: string) => jwt.sign({ userId: as, role: roles.get(as) }, env.JWT_SECRET);
  const req = async (method: string, as: string | null, path: string, body?: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, redirect: 'manual', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...(as && { authorization: `Bearer ${token(as)}` }) },
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* a picture */ }
    return { status: res.status, text, body: json };
  };
  const get = (as: string | null, path: string) => req('GET', as, path);
  const post = (as: string | null, path: string, body: object = {}) => req('POST', as, path, body);
  const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const year = todayIn('UTC').year;
  const TEEN = { year: year - 15, month: 5, day: 1 };
  const ADULT = { year: 1990, month: 5, day: 1 };
  const close = async (as: string) => { expect((await post(as, '/age', { ...TEEN, closes: true })).body).toEqual({ status: 'under_18' }); await settle(); };
  const correct = (owner: string, who: string, date: object) => req('PUT', owner, `/admin/users/${who}/birth-date`, date);
  const CLOSED = { status: 403, body: { code: 'ACCOUNT_CLOSED' } };
  const alerts = (who: string) => prisma.notification.findMany({ where: { type: 'owner_closed', body: { contains: `@${who} ` } } });
  const noReason = (text: string) => expect(text).not.toMatch(/18 (and|or)|under.?18|birth|closed because/i);

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    for (const [at, router] of routes) app.use(at, router);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await settle();
    await new Promise((r) => server.close(r));
    const mine = { startsWith: `ca${run}` };
    await prisma.stream.updateMany({ where: { creator: { userId: mine } }, data: { status: 'ENDED', replayUrl: null } });
    await prisma.user.updateMany({ where: { id: mine }, data: { hiddenFromPublic: true } });
    await prisma.ageCheck.deleteMany({ where: { userId: mine } });
    await prisma.$disconnect();
  });
  beforeEach(() => {
    out.suite.clear();
    Object.assign(out, { emits: [], cut: [], emails: [], ending: [], canceled: [], stripeDown: false, checkouts: 0, removed: [], reads: 0 });
  });

  describe('before it is saved', () => {
    it('an app that did not say "closes" is told what the date means, and nothing is saved', async () => {
      const id = await newUser();
      const r = await post(id, '/age', TEEN);
      // The older app shows these words over its form and lets them fix the date.
      expect(r).toMatchObject({ status: 400, body: { code: 'BIRTH_DATE_INVALID', closes: true, error: { message: expect.stringContaining('18 and over') } } });
      expect(r.text).not.toContain(String(TEEN.year));
      expect((await get(id, '/age')).body.status).toBe('not_given');
      expect((await post(id, '/age', { ...ADULT, closes: true })).body.status).toBe('adult');
      expect((await get(id, '/auth/me')).status).toBe(200);
    });

    it('a likely slip is still asked about first, "closes" or not', async () => {
      const id = await newUser();
      expect((await post(id, '/age', { year: year - 3, month: 1, day: 1, closes: true })).status).toBe(400);
      expect((await get(id, '/age')).body.status).toBe('not_given');
    });

    it('owners and the house account cannot close themselves, by their own answer or by a correction', async () => {
      const owner = await newUser({ role: 'ADMIN' });
      const other = await newUser({ role: 'ADMIN' });
      for (const r of [await post(owner, '/age', { ...TEEN, closes: true, sure: true }), await correct(owner, other, { ...TEEN, closes: true }), await correct(owner, owner, { ...TEEN, closes: true })]) {
        expect(r).toMatchObject({ status: 400, body: { code: 'BIRTH_DATE_INVALID' } });
      }
      expect(await prisma.ageCheck.count({ where: { userId: { in: [owner, other] } } })).toBe(0);
      const house = await prisma.user.findUnique({ where: { username: 'bewithme' } }) ?? await prisma.user.findUniqueOrThrow({ where: { id: await newUser({ username: 'bewithme' }) } });
      expect((await correct(owner, house.id, { ...TEEN, closes: true })).status).toBe(400);
      // Nor by a date that is already there.
      await prisma.ageCheck.create({ data: { userId: house.id, birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
      closedAccountsChanged();
      expect(await isClosed(house.id)).toBe(false);
      await prisma.ageCheck.delete({ where: { userId: house.id } });
      closedAccountsChanged();
    });

    it('only a date closes an account: not a report, a hidden account or a blocked one', async () => {
      const [id, by] = [await newUser(), await newUser()];
      expect((await post(by, '/moderation/report', { targetType: 'USER', targetId: id, reason: 'UNDERAGE', reportedId: id, details: 'looks 15' })).status).not.toBe(500);
      await prisma.user.update({ where: { id }, data: { hiddenFromPublic: true } });
      closedAccountsChanged();
      expect((await get(id, '/auth/me')).status).toBe(200);
    });
  });

  describe('getting in', () => {
    it('a sign-in from before stops working at once, for reading and for changing', async () => {
      const c = await newCreator();
      const other = await newUser();
      await close(c.userId);
      for (const [method, path, body] of [
        ['GET', '/auth/me'], ['GET', '/age'], ['GET', '/messages'], ['GET', '/notifications'], ['PATCH', '/users/me', { displayName: 'new' }], ['POST', '/streams', { title: 't' }],
        ['POST', '/feed/follow', { creatorId: c.id }], ['POST', '/messages/open', { userId: other }], ['POST', '/calls/start', { recipientId: other, kind: 'audio' }], ['POST', '/threads/gift', { giftType: 'rose', creatorId: c.id, surface: 'profile' }],
        ['POST', '/age', ADULT],
      ] as [string, string, object?][]) {
        const r = await req(method, c.userId, path, body);
        expect([path, r.status, r.body?.code]).toEqual([path, 403, 'ACCOUNT_CLOSED']);
        expect(r.body.error.message).toContain('support@bewithme.live');
      }
      expect((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).displayName).toBe(`Name ${c.userId}`);
      // Where signing in is optional they are a visitor, not themselves.
      expect((await get(c.userId, `/users/profile/${c.userId}`)).status).toBe(404);
    });

    it('signing in says closed only after the right password, and gives a pass that can only delete', async () => {
      const id = await newUser({ passwordHash: await bcrypt.hash('right-password', 4) });
      await close(id);
      const email = `${id}@test.local`;
      const missing = await post(null, '/auth/login', { email: 'nobody-here@test.local', password: 'x' });
      const wrong = await post(null, '/auth/login', { email, password: 'wrong' });
      expect([wrong.status, wrong.text]).toEqual([missing.status, missing.text]);
      const right = await post(null, '/auth/login', { email, password: 'right-password' });
      expect(right).toMatchObject(CLOSED);
      expect(right.body.token).toBeUndefined();
      const withPass = (method: string, path: string, body?: object) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${right.body.pass}` },
      });
      expect((await withPass('GET', '/auth/me')).status).toBe(403);
      expect((await withPass('DELETE', '/users/me', { confirm: 'DELETE' })).status).toBe(200);
      expect(await prisma.ageCheck.count({ where: { userId: id } })).toBe(0);
      // Deleting must not bring the old sign-in back to life.
      expect((await withPass('GET', '/auth/me')).status).toBe(401);
      expect((await get(id, '/auth/me')).status).toBe(401);
    });

    it.each(['/users/me', '/moderation/account'])('a closed account can still be deleted with the sign-in it had (%s)', async (path) => {
      const c = await newCreator();
      await close(c.userId);
      expect((await req('DELETE', c.userId, path, { confirm: 'DELETE' })).status).toBe(200);
      expect((await prisma.user.findUnique({ where: { id: c.userId } }))?.deletedAt ?? 'gone').toBeTruthy();
    });

    it('open apps are told and cut off, a call and a live end, and phones stay quiet', async () => {
      const c = await newCreator();
      const friend = await newUser();
      const s = await prisma.stream.create({ data: { creatorId: c.id, title: 'On now', status: 'LIVE', startedAt: new Date() } });
      await prisma.viewerSession.create({ data: { streamId: s.id, userId: c.userId } });
      const call = await prisma.call.create({ data: { callerId: friend, calleeId: c.userId, kind: 'audio', status: 'ACTIVE', answeredAt: new Date(), roomName: `room_${c.userId}` } });
      await prisma.pushDevice.create({ data: { userId: c.userId, platform: 'ios', pushToken: `tok_${c.userId}` } });
      const guest = { user: { userId: c.userId }, disconnect: vi.fn() };
      const bystander = { user: { userId: friend }, disconnect: vi.fn() };
      out.suite.set('1', guest).set('2', bystander);
      expect(await push.peopleWithPush([c.userId])).toEqual(new Set([c.userId]));
      await close(c.userId);
      expect(out.emits).toContainEqual({ room: `user:${c.userId}`, event: 'account:closed', data: {} });
      expect(out.cut).toEqual([`user:${c.userId}`]);
      expect([guest.disconnect.mock.calls.length, bystander.disconnect.mock.calls.length]).toEqual([1, 0]);
      expect((await prisma.stream.findUniqueOrThrow({ where: { id: s.id } })).status).toBe('ENDED');
      expect((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).status).toBe('ENDED');
      expect(out.removed).toContain(c.userId);
      noReason(JSON.stringify(out.emits.filter((e) => e.room === `user:${friend}`)));
      expect(await prisma.viewerSession.count({ where: { userId: c.userId, isActive: true } })).toBe(0);
      expect(await push.ringUser(c.userId, { title: 't', body: 'b' } as any)).toBe(false);
      // Kept, so that alerts work again if the account opens.
      expect(await prisma.pushDevice.count({ where: { userId: c.userId, isActive: true } })).toBe(1);
    });

    it('a socket cannot be opened again', async () => {
      const id = await newUser();
      let auth: any;
      setupChatSocket({ use: (f: any) => { auth = f; }, on: () => {}, to: () => ({}) } as any);
      const knock = () => new Promise<any>((r) => auth({ handshake: { auth: { token: token(id) } }, join: () => {}, data: {} }, (e: any) => r(e ?? 'in')));
      expect(await knock()).toBe('in');
      await close(id);
      expect(await knock()).toBeInstanceOf(Error);
    });

    it('asks the database once for many requests', async () => {
      const id = await newUser();
      closedAccountsChanged();
      out.reads = 0;
      await Promise.all(Array.from({ length: 20 }, () => get(id, '/threads/balance')));
      expect(out.reads).toBe(1);
    });
  });

  describe('to everyone else', () => {
    /** A creator who has been everywhere, a viewer who knows them, and a creator beside them. */
    const world = async () => {
      const [c, beside, viewer] = [await newCreator(), await newCreator(), await newUser({ role: 'CREATOR' })];
      const viewerCreator = (await prisma.creatorProfile.create({ data: { userId: viewer, isOnboarded: true, threadBalance: 5000 } })).id;
      const soon = new Date(Date.now() + 3_600_000);
      const make = async (who: typeof c) => {
        const [user1Id, user2Id] = [who.userId, viewer].sort();
        await prisma.userFollow.createMany({ data: [{ followerId: viewer, creatorId: who.id }, { followerId: who.userId, creatorId: viewerCreator }] });
        const conv = await prisma.conversation.create({ data: { user1Id, user2Id } });
        await prisma.directMessage.create({ data: { conversationId: conv.id, senderId: who.userId, content: 'hello', type: 'text' } });
        const show = (data: object) => prisma.stream.create({ data: { creatorId: who.id, title: `Show ${who.userId}`, ...data } as any });
        const booked = await show({ status: 'SCHEDULED', scheduledFor: soon });
        const live = await show({ status: 'LIVE', startedAt: new Date(), viewerCount: 9999 });
        const replay = await show({ status: 'ARCHIVED', startedAt: new Date(Date.now() - 900_000), endedAt: new Date(Date.now() - 1000), replayUrl: 'https://stream.mux.com/x.m3u8', muxPlaybackId: 'pb' });
        const reel = await prisma.reel.create({ data: { creatorId: who.id, videoUrl: 'https://x.test/v.mp4', caption: `Clip ${who.userId}`, hashtags: [] } });
        const story = await prisma.story.create({ data: { creatorId: who.id, mediaUrl: 'https://x.test/s.jpg', expiresAt: soon } });
        const photo = await prisma.post.create({ data: { userId: who.userId, imageUrl: 'https://x.test/p.jpg', caption: `Photo ${who.userId}` } });
        await prisma.note.create({ data: { userId: who.userId, text: `Note ${who.userId}`, expiresAt: soon } });
        const tier = await prisma.creatorTier.create({ data: { creatorId: who.id, name: 'VIP', priceCents: 500 } });
        await prisma.fanSubscription.create({ data: { userId: viewer, creatorId: who.id, tierId: tier.id, status: 'ACTIVE', provider: 'STRIPE' } });
        await prisma.fanSubscription.create({ data: { userId: who.userId, creatorId: viewerCreator, tierId: myTier.id, status: 'ACTIVE', provider: 'APPLE_IAP' } });
        await prisma.fanClubMember.create({ data: { userId: who.userId, creatorId: viewerCreator } });
        for (const p of [myPost, photo]) await prisma.postComment.create({ data: { postId: p.id, userId: who.userId, content: `Words of ${who.userId}` } });
        await prisma.reelComment.create({ data: { reelId: myReel.id, userId: who.userId, content: `Words of ${who.userId}` } });
        await prisma.storyView.create({ data: { storyId: myStory.id, userId: who.userId } });
        await prisma.chatMessage.create({ data: { streamId: myShow.id, userId: who.userId, content: `Chat of ${who.userId}` } });
        await prisma.viewerSession.create({ data: { streamId: myShow.id, userId: who.userId } });
        await prisma.streamRsvp.create({ data: { streamId: myShow.id, userId: who.userId } });
        await prisma.gift.create({ data: { senderId: who.userId, creatorId: viewerCreator, streamId: myShow.id, giftType: 'rose', threads: 50 } });
        await prisma.gift.create({ data: { senderId: viewer, creatorId: who.id, giftType: 'rose', threads: 10, surface: 'profile' } });
        return { ...who, conv: conv.id, booked: booked.id, live: live.id, replay: replay.id, reel: reel.id, story: story.id, photo: photo.id, tier: tier.id };
      };
      const myTier = await prisma.creatorTier.create({ data: { creatorId: viewerCreator, name: 'SUPPORTER', priceCents: 500 } });
      const myPost = await prisma.post.create({ data: { userId: viewer, imageUrl: 'https://x.test/me.jpg' } });
      const myReel = await prisma.reel.create({ data: { creatorId: viewerCreator, videoUrl: 'https://x.test/me.mp4', hashtags: [] } });
      const myStory = await prisma.story.create({ data: { creatorId: viewerCreator, mediaUrl: 'https://x.test/me.jpg', expiresAt: soon } });
      const myShow = await prisma.stream.create({ data: { creatorId: viewerCreator, title: 'Mine', status: 'LIVE', startedAt: new Date() } });
      return { viewer, viewerCreator, mine: { post: myPost.id, reel: myReel.id, story: myStory.id, show: myShow.id }, c: await make(c), beside: await make(beside) };
    };
    type World = Awaited<ReturnType<typeof world>>;

    /** Every list a person could turn up in. */
    const lists = (w: World) => [
      '/streams?status=LIVE&limit=100', '/streams?status=SCHEDULED&limit=100', '/streams?status=ARCHIVED&limit=100', '/streams?limit=100',
      '/replays/recent', '/replays?following=1&limit=60', '/reels?limit=50', '/reels/suggested', '/stories', '/notes', '/feed', '/feed/following', '/feed/personalized', '/feed/buckets',
      '/creators/suggested', '/creators/recent', '/creators/new', '/growth/discovery', '/recommendations/streams?limit=50', '/recommendations/creators?limit=500',
      '/search', `/search?q=${w.c.userId.slice(0, -1)}`, '/search?q=Clip', '/search?q=Show', '/search/explore', '/messages', '/notifications',
      `/posts/${w.mine.post}/comments`, `/reels/${w.mine.reel}/comments`, `/stories/${w.mine.story}/viewers`, `/streams/${w.mine.show}/rsvps`, `/streams/${w.mine.show}/chat-preview`,
      `/streams/${w.mine.show}/money-moments`, `/streams/${w.mine.show}/suite/status`, `/streams/${w.mine.show}/suite/candidates`, `/engagement/${w.mine.show}/people`, `/engagement/${w.mine.show}/metrics`,
      `/engagement/earnings/${w.mine.show}`, `/viral/leaderboard/${w.mine.show}`, `/monetization/leaderboard/${w.viewerCreator}`, `/growth/top-fans/${w.viewerCreator}`,
      `/creators/${w.viewer}/gift-wall`, '/creators/me/gift-table', '/creators/dashboard', '/creators/analytics', `/creators/growth/${w.viewerCreator}/growth-metrics`,
      `/creators/growth/${w.viewerCreator}/earnings-breakdown`, `/creators/growth/${w.viewerCreator}/post-stream-summary?streamId=${w.mine.show}`,
      '/threads/received', '/threads/away', '/threads/history', `/fan-subscriptions/creator/${w.viewerCreator}/subscribers`, '/fan-subscriptions/me', `/fan-club/${w.viewerCreator}`, '/plus/gift/recipients', '/plus/double-impact/upcoming',
      `/users/profile/${w.viewer}`, '/moderation/blocked', '/calls/ringing', '/giveaways', '/helper',
    ];
    /** Every page about a person or something of theirs. */
    const pages = (p: World['c']) => [
      `/users/profile/${p.userId}`, `/users/${p.userId}/avatar`, `/creators/${p.userId}/gift-wall`, `/creators/growth/${p.id}/growth-metrics`, `/creator-tiers/${p.id}`, `/fan-subscriptions/creator/${p.id}/subscribers`,
      `/fan-subscriptions/check/${p.id}`, `/fan-club/${p.id}`, `/growth/creator-boost/${p.id}`, `/growth/vip-status/${p.id}`, `/growth/top-fans/${p.id}`, `/monetization/leaderboard/${p.id}`,
      `/monetization/upgrade-hint/${p.id}`, `/monetization/scarcity/${p.id}`, `/plus/double-impact?creatorId=${p.id}`, `/memberships/gift/quote?creatorId=${p.id}&tierName=VIP`,
      `/posts/${p.photo}/image`, `/posts/${p.photo}/comments`, `/reels/${p.reel}`, `/reels/${p.reel}/comments`, `/stories/${p.story}/viewers`, `/calls/can-call/${p.userId}`, `/messages/${p.conv}`,
      ...[p.booked, p.live, p.replay].flatMap((id) => ['', '/preview', '/status', '/replay', '/chat-preview', '/rsvps', '/pin', '/suite/status', '/suite/my-invite'].map((x) => `/streams/${id}${x}`)
        .concat([`/engagement/${id}/people`, `/engagement/${id}/viewer-count`, `/viral/leaderboard/${id}`, `/raffle/${id}`, `/growth/should-prompt-follow/${id}`])),
    ];
    const NOTHING: World['c'] = { userId: 'nobody_at_all', id: 'nothing', conv: 'nothing', booked: 'nothing', live: 'nothing', replay: 'nothing', reel: 'nothing', story: 'nothing', photo: 'nothing', tier: 'nothing' };

    it('they are in no list and on no page, exactly as if they had never been, and are back when it opens', async () => {
      const w = await world();
      const owner = await newUser({ role: 'ADMIN' });
      const marks = [w.c.userId, w.c.id, w.c.booked, w.c.live, w.c.replay, w.c.reel, w.c.story, w.c.photo];
      const named = (text: string) => marks.filter((m) => text.includes(m));
      const visible: string[] = [];
      for (const path of lists(w)) {
        const r = await get(w.viewer, path);
        expect([path, r.status >= 500]).toEqual([path, false]);
        if (named(r.text).length) visible.push(path);
      }
      expect(visible.length).toBeGreaterThan(30); // the lists do carry them, so an empty answer below means something

      await close(w.c.userId);
      const strange: string[] = [];
      for (const as of [w.viewer, null]) {
        for (const path of lists(w)) {
          const r = await get(as, path);
          // What they paid for is still theirs to see and cancel, with nobody's name on it.
          const own = ['/fan-subscriptions/me', '/threads/history'].includes(path);
          if (named(r.text).filter((m) => m !== w.c.id || !own).length) strange.push(`${as ? 'viewer' : 'visitor'} ${path}`);
          noReason(r.text);
        }
        const theirs = pages(w.c);
        const none = pages(NOTHING);
        for (let i = 0; i < theirs.length; i++) {
          const [a, b] = [await get(as, theirs[i]), await get(as, none[i])];
          const same = (t: string) => t.replace(/"(timestamp|generatedAt|now|at)":"[^"]*"/g, '');
          if (a.status !== b.status || same(a.text) !== same(b.text)) strange.push(`${theirs[i]}: ${a.status} ${a.text.slice(0, 120)} | missing: ${b.status} ${b.text.slice(0, 120)}`);
        }
      }
      expect(strange).toEqual([]);
      // The creator beside them is where they were.
      const besideShown = [];
      for (const path of visible) if ((await get(w.viewer, path)).text.includes(w.beside.userId)) besideShown.push(path);
      expect(besideShown.length).toBeGreaterThan(25);

      expect((await correct(owner, w.c.userId, ADULT)).body).toEqual({ ageStatus: 'adult' });
      // Its live, and their seat in the room, ended when it closed; everything else is as it was.
      const back = [];
      for (const path of visible) if (!named((await get(w.viewer, path)).text).length) back.push(path);
      expect(back.filter((p) => !p.includes('LIVE') && !p.endsWith('/people') && !p.includes('/streams?limit'))).toEqual([]);
      expect((await get(w.c.userId, '/auth/me')).status).toBe(200);
    }, 60_000);

    it('what another person tries with them is answered as for nobody', async () => {
      const w = await world();
      await close(w.c.userId);
      const tries = (p: World['c']) => [
        ['POST', '/feed/follow', { creatorId: p.id }], ['POST', '/messages/open', { userId: p.userId }], ['POST', '/messages/send', { recipientId: p.userId, content: 'hi' }], ['POST', '/moderation/block', { userId: p.userId }], ['POST', `/fan-club/${p.id}/join`], ['POST', `/reels/${p.reel}/view`], ['POST', `/reels/${p.reel}/share`], ['POST', `/engagement/${p.live}/heart-tap`, { count: 1 }], ['POST', '/fan-subscriptions/prepare-iap', { tierId: p.tier }], ['POST', '/calls/start', { recipientId: p.userId, kind: 'audio' }],
        ['POST', `/streams/${p.replay}/like`], ['POST', `/streams/${p.booked}/rsvp`], ['POST', `/reels/${p.reel}/like`], ['POST', `/reels/${p.reel}/comment`, { content: 'x' }],
        ['POST', `/posts/${p.photo}/like`], ['POST', `/posts/${p.photo}/comments`, { content: 'x' }], ['POST', `/stories/${p.story}/view`], ['POST', `/engagement/${p.live}/join`],
        ['POST', '/fan-subscriptions/checkout', { tierId: p.tier }], ['POST', '/memberships/gift', { creatorId: p.id, recipientUserId: w.beside.userId, tierName: 'VIP', months: 1 }],
        ['POST', '/memberships/gift', { creatorId: w.beside.id, recipientUserId: p.userId, tierName: 'VIP', months: 1 }], ['POST', '/plus/gift', { recipientUserId: p.userId, months: 1 }],
        ['POST', '/pools', { streamId: p.live, giftType: 'crown' }], ['POST', '/threads/gift', { giftType: 'rose', streamId: p.live }],
        ['POST', '/threads/gift', { giftType: 'rose', creatorId: p.id, surface: 'profile' }], ['POST', '/threads/gift', { giftType: 'rose', streamId: p.replay, surface: 'replay' }],
      ] as [string, string, object?][];
      await prisma.user.update({ where: { id: w.viewer }, data: { threadBalance: 1000 } });
      const [theirs, none] = [tries(w.c), tries(NOTHING)];
      const strange: string[] = [];
      for (let i = 0; i < theirs.length; i++) {
        const [a, b] = [await req(theirs[i][0], w.viewer, theirs[i][1], theirs[i][2]), await req(none[i][0], w.viewer, none[i][1], none[i][2])];
        noReason(a.text);
        if (a.status !== b.status || a.text !== b.text) strange.push(`${JSON.stringify(theirs[i]).slice(0, 90)}: ${a.status} ${a.text.slice(0, 110)} | ${b.status} ${b.text.slice(0, 110)}`);
      }
      expect(strange).toEqual([]);
      expect(out.checkouts).toBe(0);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: w.viewer } })).threadBalance).toBe(1000);
      // Making the same name again must not say why it can't be had.
      const taken = await post(null, '/auth/register', { email: `${w.c.userId}@test.local`, username: `new${run}`, displayName: 'x', password: 'long-enough' });
      expect(taken.status).toBe(409);
      noReason(taken.text);
    }, 30_000);

    it('owners still see them, marked closed; moderators do not', async () => {
      const w = await world();
      const [owner, mod] = [await newUser({ role: 'ADMIN' }), await newUser({ role: 'MODERATOR' })];
      await close(w.c.userId);
      const row = async (as: string, who: string) => (await get(as, `/admin/users?search=${who}`)).body.users[0];
      expect(await row(owner, w.c.userId)).toMatchObject({ id: w.c.userId, closed: true, ageStatus: 'under_18' });
      expect(await row(owner, w.beside.userId)).toMatchObject({ closed: false, ageStatus: 'not_given' });
      expect(await row(mod, w.c.userId)).toBeUndefined();
      expect((await get(owner, `/users/profile/${w.c.userId}`)).body.user).toMatchObject({ id: w.c.userId, closed: true });
      expect((await get(owner, `/users/profile/${w.beside.userId}`)).body.user.closed).toBeUndefined();
      expect((await get(owner, `/streams/${w.c.replay}`)).status).toBe(200);
      expect((await get(owner, `/reels/${w.c.reel}`)).status).toBe(200);
      expect((await get(mod, `/users/profile/${w.c.userId}`)).status).toBe(404);
      // Making them an owner would open the account without anyone looking at the birthday.
      expect((await req('PATCH', owner, `/admin/users/${w.c.userId}/role`, { role: 'ADMIN' })).status).toBe(409);
    });
  });

  describe('opening again', () => {
    it('turning 18 opens it by itself', async () => {
      const c = await newCreator();
      await close(c.userId);
      const today = todayIn('UTC');
      await prisma.ageCheck.update({ where: { userId: c.userId }, data: { timeZone: 'UTC', birthDate: new Date(Date.UTC(today.year - 18, today.month - 1, today.day)) } });
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16_000); // noticed within seconds, with nobody doing anything
      expect((await get(c.userId, '/auth/me')).status).toBe(200);
      expect((await get(null, `/users/profile/${c.userId}`)).status).toBe(200);
      later.mockRestore();
    });

    it('an owner has to say yes before a date that closes an account is saved, and can undo it', async () => {
      const [owner, id] = [await newUser({ role: 'ADMIN' }), await newUser()];
      expect(await correct(owner, id, TEEN)).toMatchObject({ status: 400, body: { closes: true } });
      expect((await get(id, '/auth/me')).status).toBe(200);
      expect((await correct(owner, id, { ...TEEN, closes: true })).body).toEqual({ ageStatus: 'under_18' });
      expect(await get(id, '/auth/me')).toMatchObject(CLOSED);
      await settle();
      expect((await alerts(id))[0].body).toContain('An owner changed the birthday');
      expect((await correct(owner, id, { year: year - 14, month: 5, day: 1 })).status).toBe(200); // closed already: nothing new to warn about
      expect((await correct(owner, id, ADULT)).body).toEqual({ ageStatus: 'adult' });
      expect((await get(id, '/auth/me')).status).toBe(200);
    });
  });

  describe('money', () => {
    const member = async (userId: string, creatorId: string, data: object = {}) => {
      const tier = await prisma.creatorTier.upsert({ where: { creatorId_name: { creatorId, name: 'VIP' } }, update: {}, create: { creatorId, name: 'VIP', priceCents: 500 } });
      const id = `sub_${userId}`;
      await prisma.fanSubscription.create({ data: { userId, creatorId, tierId: tier.id, status: 'ACTIVE', provider: 'STRIPE', providerSubscriptionId: id, currentPeriodEnd: new Date(Date.now() + 864e5 * 9), ...data } });
      return id;
    };

    it('nobody is charged again, what is paid for runs out by itself, and every balance stays', async () => {
      const [c, other] = [await newCreator({ threadBalance: 12_000 }), await newCreator()];
      const [fan, late, appleFan, otherFan] = [await newUser(), await newUser(), await newUser(), await newUser()];
      await prisma.user.update({ where: { id: c.userId }, data: { threadBalance: 340 } });
      const paid = await member(fan, c.id);
      const unpaid = await member(late, c.id, { status: 'PAST_DUE' });
      out.at[unpaid] = 'past_due';
      await member(appleFan, c.id, { provider: 'APPLE_IAP' });
      const own = await member(c.userId, other.id);
      await member(otherFan, other.id);
      await prisma.subscription.create({ data: { userId: c.userId, tier: 'PLUS', status: 'ACTIVE', provider: 'STRIPE', providerSubscriptionId: `plus_${c.userId}` } as any });
      await prisma.payoutRequest.create({ data: { creatorId: c.id, amountCents: 2500, threads: 2500, method: 'wise', handle: 'x' } });
      const gifts = await prisma.gift.create({ data: { senderId: fan, creatorId: c.id, giftType: 'rose', threads: 10, surface: 'profile' } });

      await close(c.userId);
      await vi.waitFor(async () => expect(await alerts(c.userId)).not.toHaveLength(0));
      expect(new Set(out.ending)).toEqual(new Set([paid, own, `plus_${c.userId}`]));
      expect(out.canceled).toEqual([unpaid]);
      const sub = (userId: string) => prisma.fanSubscription.findFirstOrThrow({ where: { userId } });
      expect(await sub(fan)).toMatchObject({ status: 'ACTIVE', cancelAtPeriodEnd: true, revokedAt: null });
      expect(await sub(late)).toMatchObject({ status: 'CANCELED' });
      expect(await sub(appleFan)).toMatchObject({ status: 'ACTIVE', cancelAtPeriodEnd: false }); // only they can stop it
      expect(await sub(otherFan)).toMatchObject({ status: 'ACTIVE', cancelAtPeriodEnd: false });

      expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: c.id } })).threadBalance).toBe(12_000);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).threadBalance).toBe(340);
      expect(await prisma.payoutRequest.findMany({ where: { creatorId: c.id } })).toMatchObject([{ status: 'PENDING', amountCents: 2500 }]);
      expect(await prisma.gift.count({ where: { id: gifts.id } })).toBe(1);

      for (const id of [fan, late, appleFan]) {
        const told = await prisma.notification.findMany({ where: { userId: id } });
        expect(told).toHaveLength(1);
        const text = JSON.stringify(told.map((t: any) => [t.title, t.body]));
        noReason(text);
        expect(text).not.toContain(c.userId);
      }
      const [a] = await alerts(c.userId);
      expect(a.body).toContain('correct the birthday under Users');
      expect(a.body).toContain('money to decide on');
      expect(a.body).toMatch(/12000 Threads/);
      expect(a.body).toContain('$25.00');
      expect(a.body).toContain('340 Threads');
      expect(a.body).toContain('3 card memberships'.replace('3', '4'));
      expect(a.body).toContain('through Apple');
      expect(a.body + JSON.stringify(a.data) + out.emails.join()).not.toMatch(new RegExp(`${TEEN.year}-0?5|birthDate`));

      // Opening again is not held up by any of it.
      const owner = await newUser({ role: 'ADMIN' });
      await correct(owner, c.userId, ADULT);
      expect((await get(c.userId, '/threads/balance')).body.balance).toBe(340);
      expect(await sub(fan)).toMatchObject({ status: 'ACTIVE' });
    });

    it('Stripe being away is tried again, and owners and fans hear it once', async () => {
      const [c, fan] = [await newCreator(), await newUser()];
      const id = await member(fan, c.id);
      out.stripeDown = true;
      await close(c.userId);
      const mine = await alerts(c.userId);
      expect(mine[0].body).toContain('could not be stopped yet');
      expect(await prisma.fanSubscription.findFirstOrThrow({ where: { userId: fan } })).toMatchObject({ cancelAtPeriodEnd: false });
      out.stripeDown = false;
      for (let i = 0; i < 3; i++) await sweepClosedAccounts();
      expect(out.ending).toEqual([id]);
      expect(await alerts(c.userId)).toHaveLength(mine.length);
      expect(await prisma.notification.count({ where: { userId: fan } })).toBe(1);
      // A payment page opened before it closed and paid after: kept, and its renewal is stopped too.
      const lateFan = await newUser();
      const lateId = await member(lateFan, c.id);
      await sweepClosedAccounts();
      expect(out.ending).toEqual([id, lateId]);
    });

    it('gifted Plus months stay when the card membership under them ended long ago', async () => {
      const until = new Date(Date.now() + 864e5 * 300);
      for (const at of ['missing', 'canceled', 'active', 'past_due']) {
        const c = await newCreator();
        const id = `plus_${c.userId}`;
        out.at[id] = at;
        await prisma.subscription.create({ data: { userId: c.userId, tier: 'PLUS', status: 'ACTIVE', source: 'GIFT', cancelAtPeriodEnd: true, currentPeriodEnd: until, provider: 'STRIPE', providerSubscriptionId: id } as any });
        await close(c.userId);
        await sweepClosedAccounts();
        expect(await prisma.subscription.findUniqueOrThrow({ where: { userId: c.userId } }), at).toMatchObject({ status: 'ACTIVE', currentPeriodEnd: until });
        const [a] = await alerts(c.userId);
        expect(a.body, at).not.toContain('could not be stopped');
        expect(a.body.includes('1 card membership will not renew'), at).toBe(at === 'active' || at === 'past_due');
        expect(out.ending.includes(id), at).toBe(at === 'active');
        expect(out.canceled.includes(id), at).toBe(at === 'past_due');
      }
    });

    it('a late payment that went through is not cut short, though our row still says unpaid', async () => {
      const [c, fan] = [await newCreator(), await newUser()];
      const id = await member(fan, c.id, { status: 'PAST_DUE' }); // Stripe already says active
      await close(c.userId);
      for (let i = 0; i < 2; i++) await sweepClosedAccounts();
      expect(out.canceled).toEqual([]);
      expect(out.ending).toEqual([id]);
      expect(await prisma.fanSubscription.findFirstOrThrow({ where: { userId: fan } })).toMatchObject({ status: 'PAST_DUE', cancelAtPeriodEnd: true });
      expect(await prisma.notification.count({ where: { userId: fan } })).toBe(1);
    });

    it('closes for good even when the list of closed accounts cannot be read just then', async () => {
      const c = await newCreator();
      await get(c.userId, '/age'); // a list from before is in memory
      out.listDown = true;
      await close(c.userId);
      out.listDown = false;
      expect(out.emits).toContainEqual({ room: `user:${c.userId}`, event: 'account:closed', data: {} });
      expect(out.cut).toContain(`user:${c.userId}`);
      await vi.waitFor(async () => expect(await alerts(c.userId)).not.toHaveLength(0));
    });

    it('someone who answered before accounts closed is settled too, without answering again', async () => {
      const [c, fan] = [await newCreator(), await newUser()];
      const id = await member(fan, c.id);
      await prisma.ageCheck.create({ data: { userId: c.userId, birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
      closedAccountsChanged();
      expect(await get(c.userId, '/auth/me')).toMatchObject(CLOSED);
      await sweepClosedAccounts();
      expect(out.ending).toEqual([id]);
      expect(await alerts(c.userId)).not.toHaveLength(0);
    });
  });
});
