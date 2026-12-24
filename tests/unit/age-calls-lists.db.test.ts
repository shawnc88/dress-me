import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// Under 18: no video calls, not suggested to strangers, no "live" alert. Real
// routes, a real migrated throwaway LOCAL Postgres; LiveKit, Mux, email and
// phones are stand-ins, but the call passes are the real ones.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, {
  LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long', LIVEKIT_WS_URL: 'wss://livekit.test',
  MUX_TOKEN_ID: 'x', MUX_TOKEN_SECRET: 'x', MUX_WEBHOOK_SECRET: 'whsec',
});

const out = vi.hoisted(() => ({
  emits: [] as { room: string; event: string; data: any }[], micOnly: [] as string[], removed: [] as string[], closed: [] as string[],
  camera: false as boolean | null, micOnlyWorks: true, rung: [] as string[], team: [] as string[], owners: [] as string[],
  whenRoomMade: null as null | (() => Promise<unknown>),
  ageLooks: 0, onSecondLook: null as null | (() => Promise<unknown>),
}));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({
  ...(await real<object>()), isMuxConfigured: () => true, completeMuxStream: async () => {}, disableMuxStream: async () => {}, enableMuxStream: async () => {},
}));
vi.mock('../../server/src/services/streaming/livekit', async (real) => ({
  ...(await real<object>()),
  createCallRoom: async () => { await out.whenRoomMade?.(); }, countRoomParticipants: async () => 2, deleteRoom: async (r: string) => { out.closed.push(r); },
  removeFromRoom: async (_: string, id: string) => { out.removed.push(id); return true; },
  callHasCamera: async () => out.camera,
  allowMicOnly: async (_: string, id: string) => { out.micOnly.push(id); return out.micOnlyWorks; },
  stopEgress: async () => {}, peopleInRoom: async () => [],
}));
// Lets an answer land between the two looks a starting show gets.
vi.mock('../../server/src/services/ageCheck', async (real) => {
  const actual = await real<typeof import('../../server/src/services/ageCheck')>();
  return {
    ...actual,
    ageStatus: async (...args: Parameters<typeof actual.ageStatus>) => {
      const answer = out.onSecondLook;
      if (answer && ++out.ageLooks === 2) { out.onSecondLook = null; await answer(); }
      return actual.ageStatus(...args);
    },
  };
});
vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (event: string, data: any) => { out.emits.push({ room, event, data }); } }) },
}));
vi.mock('../../server/src/services/pushNotifications', async (real) => ({
  ...(await real<object>()), sendPushToUser: async () => {}, ringUser: async (id: string) => { out.rung.push(id); return true; },
  peopleWithPush: async (ids?: string[]) => new Set((ids ?? []).filter((id) => id.startsWith('acl'))),
}));
vi.mock('../../server/src/services/email', async (real) => ({
  ...(await real<object>()), sendModerationAlert: async (t: string) => { out.team.push(t); }, sendOwnerEmail: async () => {},
}));
vi.mock('../../server/src/services/ownerAlerts', () => ({ alertOwners: async (a: any) => { out.owners.push(a.type); } }));

const ME = 'Video calls are for people 18 and over. Voice calls still work.';
const THEM = "This person can't take video calls.";

describe.skipIf(!isLocal)('under 18: calls, suggestions and live alerts (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  Object.assign(env, { MUX_WEBHOOK_SECRET: 'whsec' });
  const { prisma } = await import('../../server/src/utils/prisma');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { todayIn } = await import('../../server/src/utils/age');
  const { notifyCreatorLive } = await import('../../server/src/services/smartPush');
  const { correctBirthDate } = await import('../../server/src/services/birthDate');
  const { closedAccountsChanged } = await import('../../server/src/services/closedAccounts');
  const { stopVideoCalls } = await import('../../server/src/routes/calls');
  const { muxWebhookRouter } = await import('../../server/src/routes/muxWebhook');
  const routes = await Promise.all([
    ['age', 'ageRouter', '/age'], ['calls', 'callRouter', '/calls'], ['creators', 'creatorRouter', '/creators'], ['users', 'userRouter', '/users'],
    ['recommendations', 'recommendationRouter', '/recommendations'], ['growth', 'growthRouter', '/growth'], ['search', 'searchRouter', '/search'],
    ['feed', 'feedRouter', '/feed'], ['personalizedFeed', 'personalizedFeedRouter', '/feed'],
  ].map(async ([file, name, at]) => [at, ((await import(`../../server/src/routes/${file}.ts`)) as any)[name]] as const));

  let server: any;
  let n = 0;
  const letters = (x: number) => String(x).replace(/\d/g, (d) => 'qrstuvwxyz'[+d]);
  const run = letters(Date.now());
  const newUser = async (data: object = {}) => {
    // Letters only, so a number can never turn up inside an id by chance.
    const id = `acl${run}x${letters(++n)}`;
    await prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: `Person ${id}`, passwordHash: 'x', avatarUrl: 'https://x.test/a.jpg', ...data } });
    return id;
  };
  const newCreator = async () => {
    const userId = await newUser({ role: 'CREATOR' });
    // Each earns more than the last: the lists hold a few people, most earned first.
    return { userId, id: (await prisma.creatorProfile.create({ data: { userId, isOnboarded: true, category: `cat${run}`, totalEarnings: 9_000_000 + n } })).id };
  };
  const req = async (method: string, as: string | null, path: string, body?: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(as && { authorization: `Bearer ${jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET)}` }) },
    });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any };
  };
  const get = (as: string | null, path: string) => req('GET', as, path);
  const post = (as: string, path: string, body: object = {}) => req('POST', as, path, body);
  const year = todayIn('UTC').year;
  const teen = (as: string) => post(as, '/age', { year: year - 15, month: 5, day: 1, closes: true });
  /** Owners are never closed, so one who answered before accounts closed still has an account, with no video calls. */
  const ownerTeen = async (userId: string) => {
    await prisma.user.update({ where: { id: userId }, data: { role: 'ADMIN' } });
    await prisma.ageCheck.create({ data: { userId, birthDate: new Date(Date.UTC(year - 15, 4, 1)) } });
    closedAccountsChanged();
    await stopVideoCalls(userId);
  };
  const adult = (as: string) => post(as, '/age', { year: 1990, month: 5, day: 1 });
  /** Two people who may call each other. */
  const pair = async () => {
    const [a, b] = [await newUser(), await newUser()];
    const [user1Id, user2Id] = [a, b].sort();
    const conv = await prisma.conversation.create({ data: { user1Id, user2Id } });
    for (const senderId of [a, b]) await prisma.directMessage.create({ data: { conversationId: conv.id, senderId, content: 'hi', type: 'text' } });
    return [a, b] as const;
  };
  const start = (from: string, to: string, kind: 'video' | 'audio') => post(from, '/calls/start', { recipientId: to, kind });
  const call = (id: string) => prisma.call.findUniqueOrThrow({ where: { id } });
  const sources = (token: string) => (jwt.decode(token) as any).video.canPublishSources;
  const told = (id: string, event: string) => out.emits.filter((e) => e.room === `user:${id}` && e.event === event).map((e) => e.data);
  // Not a bare 18: ids and times are full of digits.
  const noReason = (text: string) => expect(text).not.toMatch(/18 (and|or)|under.?18|birth|adult|\bage\b/i);

  beforeAll(async () => {
    const app = express();
    app.use('/mux', muxWebhookRouter);
    app.use(express.json());
    for (const [at, router] of routes) app.use(at, router);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    const mine = { startsWith: `acl${run}` };
    await prisma.call.deleteMany({ where: { callerId: mine } });
    const creatorId = { in: (await prisma.creatorProfile.findMany({ where: { userId: mine }, select: { id: true } })).map((c) => c.id) };
    await prisma.featuredSlot.deleteMany({ where: { creatorId } });
    await prisma.creatorBoost.deleteMany({ where: { creatorId } });
    await prisma.stream.deleteMany({ where: { creatorId } });
    await prisma.ageCheck.deleteMany({ where: { userId: mine } });
    await prisma.conversation.deleteMany({ where: { OR: [{ user1Id: mine }, { user2Id: mine }] } });
    await prisma.user.deleteMany({ where: { id: mine } });
    await prisma.$disconnect();
  });
  beforeEach(() => {
    Object.assign(out, { emits: [], micOnly: [], removed: [], closed: [], camera: false, micOnlyWorks: true, rung: [], team: [], owners: [], whenRoomMade: null, ageLooks: 0, onSecondLook: null });
  });

  describe('video calls', () => {
    it('someone under 18 cannot start one and is told politely; nobody can start one to them, and is not told why', async () => {
      const [a, b] = await pair();
      await ownerTeen(a);
      const mine = await start(a, b, 'video');
      expect([mine.status, mine.body.error.message]).toEqual([403, ME]);
      const theirs = await start(b, a, 'video');
      expect([theirs.status, theirs.body.error.message]).toEqual([403, THEM]);
      noReason(theirs.text);
      expect(await prisma.call.count({ where: { callerId: { in: [a, b] } } })).toBe(0);
      expect(out.emits.filter((e) => e.event === 'call:incoming')).toEqual([]);
    });

    it('the buttons know: voice yes, video no, each side with its own words', async () => {
      const [a, b] = await pair();
      const both = { allowed: true, reason: null };
      expect((await get(b, `/calls/can-call/${a}`)).body).toEqual({ ...both, video: both });
      await ownerTeen(a);
      expect((await get(a, `/calls/can-call/${b}`)).body).toEqual({ ...both, video: { allowed: false, reason: ME } });
      expect((await get(b, `/calls/can-call/${a}`)).body).toEqual({ ...both, video: { allowed: false, reason: THEM } });
      // Someone who may not call at all learns nothing new.
      const stranger = await newUser();
      const no = 'You can call once they message you back.';
      expect((await get(stranger, `/calls/can-call/${a}`)).body).toEqual({ allowed: false, reason: no, video: { allowed: false, reason: no } });
      expect((await start(stranger, a, 'video')).body.error.message).toBe(no);
    });

    it('no birth date is not asked and not stopped, and neither is an adult', async () => {
      const [a, b] = await pair();
      await adult(b);
      const s = await start(a, b, 'video');
      expect(s.status).toBe(201);
      expect(s.body.noCamera).toBeNull();
      const yes = await post(b, `/calls/${s.body.call.id}/accept`);
      expect(yes.status).toBe(200);
      for (const t of [s.body.token, yes.body.token]) expect(sources(t)).toBeUndefined();
      await adult(a); // an adult's answer leaves the call alone
      expect((await call(s.body.call.id)).status).toBe('ACTIVE');
    });

    it('a voice call works as before, but LiveKit takes no camera from either side', async () => {
      const [a, b] = await pair();
      await ownerTeen(a);
      for (const [from, to] of [[a, b], [b, a]]) {
        const s = await start(from, to, 'audio');
        expect(s.status).toBe(201);
        const yes = await post(to, `/calls/${s.body.call.id}/accept`);
        expect(yes.status).toBe(200);
        for (const t of [s.body.token, yes.body.token]) expect(sources(t)).toEqual(['microphone']);
        expect({ [from]: s.body.noCamera, [to]: yes.body.noCamera }).toEqual({ [a]: ME, [b]: THEM });
        await post(from, `/calls/${s.body.call.id}/end`);
      }
    });

    it('a video call that is somehow still ringing cannot be answered, by either', async () => {
      for (const under of ['caller', 'callee'] as const) {
        const [a, b] = await pair();
        const who = under === 'caller' ? a : b;
        await ownerTeen(who);
        const c = await prisma.call.create({ data: { callerId: a, calleeId: b, kind: 'video', roomName: `r_${run}_${++n}` } });
        const r = await post(b, `/calls/${c.id}/accept`);
        expect([r.status, r.body.error.message]).toEqual([403, who === b ? ME : THEM]);
        expect(r.text).not.toContain('token');
        expect(['DECLINED', 'CANCELED']).toContain((await call(c.id)).status);
        expect(told(who, 'call:ended')[0].message).toBe(ME);
        expect(told(who === a ? b : a, 'call:ended')[0].message).toBe(THEM);
      }
    });

    it('saying so during a video call ends it for both, and their pass with it', async () => {
      for (const answered of [true, false]) {
        const [a, b] = await pair();
        const s = await start(a, b, 'video');
        const id = s.body.call.id;
        if (answered) await post(b, `/calls/${id}/accept`);
        await ownerTeen(b);
        expect((await call(id)).status).toBe(answered ? 'ENDED' : 'DECLINED');
        expect(told(b, 'call:ended')).toEqual([expect.objectContaining({ callId: id, message: ME })]);
        expect(told(a, 'call:ended')).toEqual([expect.objectContaining({ callId: id, message: THEM })]);
        noReason(JSON.stringify(out.emits.filter((e) => e.room === `user:${a}`)));
        expect(out.removed).toContain(b);
        expect(out.closed).toContain(s.body.call ? (await call(id)).roomName : '');
      }
    });

    it('an answer that lands while the call is being placed stops it before it rings', async () => {
      const [a, b] = await pair();
      out.whenRoomMade = () => ownerTeen(b);
      expect((await start(a, b, 'video')).status).toBe(409);
      expect(told(b, 'call:incoming')).toEqual([]);
      expect(await prisma.call.count({ where: { callerId: a, status: { in: ['RINGING', 'ACTIVE'] } } })).toBe(0);
    });

    it('saying so during a voice call keeps it going without cameras; a camera already on ends it', async () => {
      const voice = async () => {
        const [a, b] = await pair();
        const id = (await start(a, b, 'audio')).body.call.id;
        await post(b, `/calls/${id}/accept`);
        return { a, b, id };
      };
      const calm = await voice();
      await ownerTeen(calm.a);
      expect((await call(calm.id)).status).toBe('ACTIVE');
      expect(new Set(out.micOnly)).toEqual(new Set([calm.a, calm.b]));
      expect(told(calm.a, 'call:camera')[0]).toEqual({ callId: calm.id, noCamera: ME });
      expect(told(calm.b, 'call:camera')[0]).toEqual({ callId: calm.id, noCamera: THEM });

      for (const state of [{ camera: true }, { camera: null }, { camera: false, micOnlyWorks: false }]) {
        Object.assign(out, { camera: false, micOnlyWorks: true });
        const c = await voice();
        Object.assign(out, state);
        await ownerTeen(c.b);
        expect((await call(c.id)).status).toBe('ENDED');
        // Talk of video only where there was a camera.
        const words = state.camera ? [THEM, ME] : ['Call ended', 'Call ended'];
        expect([c.a, c.b].map((id) => told(id, 'call:ended').map((e) => e.message))).toEqual(words.map((w) => [w]));
      }
    });
  });

  describe('suggestions', () => {
    it('"New here" lists only people known to be adults, from the moment they answer', async () => {
      const [yes, no, unknown] = [await newCreator(), await newCreator(), await newCreator()];
      await adult(yes.userId);
      await teen(no.userId);
      const names = async () => ((await get(null, '/creators/new')).body.people as any[]).map((p) => p.username);
      let list = await names();
      expect(list).toContain(yes.userId);
      expect(list).not.toContain(no.userId);
      expect(list).not.toContain(unknown.userId);
      await adult(unknown.userId);
      list = await names();
      expect(list[0]).toBe(unknown.userId);
      const { text } = await get(null, '/creators/new');
      expect(text).not.toMatch(/adult|under_18|birth|not_given/);
    });

    it('people left out do not use up places in "New here"', async () => {
      const old = await newCreator();
      await adult(old.userId);
      await prisma.user.update({ where: { id: old.userId }, data: { createdAt: new Date(Date.now() - 60_000) } });
      const before = ((await get(null, '/creators/new')).body.people as any[]).length;
      for (let i = 0; i < 13; i++) await newCreator();
      expect(((await get(null, '/creators/new')).body.people as any[]).length).toBe(before);
    });

    it('the list on Home of who posted lately leaves out under 18, whatever they posted, and gives no hint', async () => {
      const viewer = await newUser();
      const post = {
        clip: (c: any, at: Date) => prisma.reel.create({ data: { creatorId: c.id, videoUrl: 'https://x.test/v.mp4', createdAt: at } }),
        photo: (c: any, at: Date) => prisma.post.create({ data: { userId: c.userId, imageUrl: 'https://x.test/p.jpg', createdAt: at } }),
        recording: (c: any, at: Date) => prisma.stream.create({ data: { creatorId: c.id, title: 'x', status: 'ARCHIVED', replayUrl: 'https://stream.mux.com/x.m3u8', startedAt: new Date(at.getTime() - 600_000), endedAt: at } }),
      };
      const pairs: { no: any; unknown: any }[] = [];
      let at = Date.now() - 60_000;
      for (const make of Object.values(post)) {
        const [no, unknown] = [await newCreator(), await newCreator()];
        await make(unknown, new Date(at -= 1000));
        await make(no, new Date(at -= 1000));
        pairs.push({ no, unknown });
      }
      const [hidden, blocker, brief] = [await newCreator(), await newCreator(), await newCreator()];
      await prisma.user.update({ where: { id: hidden.userId }, data: { hiddenFromPublic: true } });
      await prisma.userBlock.create({ data: { blockerId: blocker.userId, blockedId: viewer } });
      for (const c of [hidden, blocker]) for (const make of Object.values(post)) await make(c, new Date());
      await prisma.stream.create({ data: { creatorId: brief.id, title: 'x', status: 'ARCHIVED', replayUrl: 'https://stream.mux.com/x.m3u8', startedAt: new Date(Date.now() - 5000), endedAt: new Date() } });
      onTestFinished(async () => { await prisma.reel.deleteMany({ where: { videoUrl: 'https://x.test/v.mp4' } }); });

      const names = async (as: string | null) => ((await get(as, '/creators/recent')).body.people as any[]).map((p) => p.username).filter((u) => u.startsWith(`acl${run}`));
      expect(await names(viewer)).toEqual(pairs.flatMap((p) => [p.unknown.userId, p.no.userId]));
      for (const { no } of pairs) await teen(no.userId);
      expect(await names(viewer)).toEqual(pairs.map((p) => p.unknown.userId));
      expect(await names(pairs[0].unknown.userId)).not.toContain(pairs[0].unknown.userId); // never yourself
      const { body, text } = await get(null, '/creators/recent');
      noReason(text);
      for (const p of body.people) expect(Object.keys(p).sort()).toEqual(['avatarUrl', 'creatorId', 'displayName', 'username']);
    });

    it('under 18 is in no list that suggests creators; no birth date stays in them', async () => {
      const [no, unknown, viewer] = [await newCreator(), await newCreator(), await newUser()];
      await prisma.featuredSlot.deleteMany({});
      // Search shows any 40 creators, so those left behind by other tests step aside.
      const others = (await prisma.user.findMany({ where: { hiddenFromPublic: false, id: { not: { startsWith: `acl${run}` } } }, select: { id: true } })).map((u) => u.id);
      const hide = (hiddenFromPublic: boolean) => prisma.user.updateMany({ where: { id: { in: others } }, data: { hiddenFromPublic } });
      await hide(true);
      onTestFinished(async () => { await hide(false); });
      for (const [position, c] of [no, unknown].entries()) {
        await prisma.featuredSlot.create({ data: { creatorId: c.id, position: position + 1 } });
        await prisma.creatorBoost.create({ data: { creatorId: c.id, boostType: 'rising', boostScore: 9999, expiresAt: new Date(Date.now() + 3600_000) } });
        await prisma.userFollow.create({ data: { followerId: viewer, creatorId: c.id } });
        await prisma.stream.create({ data: { creatorId: c.id, title: `Show of ${c.userId}`, status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 60_000 + position) } });
      }
      const lists = [`/creators/suggested?categories=cat${run}`, '/creators/suggested', '/recommendations/creators?limit=500', '/recommendations/streams',
        '/growth/discovery', '/search', '/feed', '/feed/personalized'];
      const has = async (path: string, who: string) => {
        const { status, body } = await get(viewer, path);
        expect(status, path).toBe(200);
        return JSON.stringify(path === '/feed/personalized' ? body.risingCreators : body).includes(who);
      };
      const featured = async () => ((await get(viewer, '/search/explore')).body.featured as any[]).map((f) => f.creatorId);
      for (const path of lists) expect(await has(path, no.userId), `${path} before`).toBe(true);
      expect(await featured()).toEqual([no.id, unknown.id]);
      await teen(no.userId);
      for (const path of lists) {
        expect(await has(path, no.userId), path).toBe(false);
        expect(await has(path, unknown.userId), path).toBe(true);
      }
      expect(await featured()).toEqual([unknown.id]);
      // Nor by typing the name or opening their page: the account is closed.
      expect((await get(viewer, `/search?q=${no.userId}`)).text).not.toContain(`Person ${no.userId}`);
      expect((await get(viewer, `/users/profile/${no.userId}`)).status).toBe(404);
    });
  });

  describe('live alerts', () => {
    const mux = async (type: string, data: object) => {
      const body = JSON.stringify({ id: `evt_${run}_${++n}`, type, data });
      const t = Math.floor(Date.now() / 1000);
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mux`, {
        method: 'POST', body,
        headers: { 'content-type': 'application/json', 'mux-signature': `t=${t},v1=${createHmac('sha256', 'whsec').update(`${t}.${body}`).digest('hex')}` },
      });
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 250));
    };
    const active = (id: string, asset = 'as') => mux('video.live_stream.active', { id, active_asset_id: asset });
    const minutes = (m: number) => new Date(Date.now() - m * 60_000);
    /** A creator with a follower, and their show. */
    const booked = async (data: object = {}) => {
      const c = await newCreator();
      const fan = await newUser();
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      const s = await prisma.stream.create({ data: { creatorId: c.id, title: 'My show', muxStreamId: `mx_${run}_${++n}`, muxStreamKey: 'sk', ...data } });
      return { ...c, fan, key: s.muxStreamId!, show: () => prisma.stream.findUniqueOrThrow({ where: { id: s.id } }), sid: s.id };
    };
    const silent = async (b: { id: string; fan: string }) => {
      expect(out.rung).toEqual([]);
      expect(out.team).toEqual([]);
      expect(out.owners.filter((t) => t === 'owner_live')).toEqual([]);
      expect(await prisma.notificationDelivery.count({ where: { data: { path: ['creatorId'], equals: b.id } } })).toBe(0);
      expect(await prisma.notification.count({ where: { type: 'stream_live', data: { path: ['creatorId'], equals: b.id } } })).toBe(0);
      expect(out.emits.filter((e) => JSON.stringify(e).includes('stream_live'))).toEqual([]);
      expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: b.id } })).isLive).toBe(false);
      expect(await prisma.creatorBoost.count({ where: { creatorId: b.id } })).toBe(0);
    };

    for (const who of ['under 18', 'no birth date'] as const) {
      it(`a show turned away (${who}) keeps its old end, is never live, alerts nobody and is no replay`, async () => {
        // It ended 20 minutes ago: too long for a dropped live, inside the half hour that clears an end.
        const b = await booked({ status: 'ENDED', startedAt: minutes(60), endedAt: minutes(20) });
        if (who === 'under 18') await teen(b.userId);
        const before = await b.show();
        await active(b.key, 'turned');
        const after = await b.show();
        expect(after.endedAt).toEqual(before.endedAt);
        expect(after.startedAt).toEqual(before.startedAt);
        expect(after.status).toBe('ENDED');
        await mux('video.asset.ready', { id: 'turned', live_stream_id: b.key, playback_ids: [{ id: 'pb' }] });
        expect((await b.show()).replayUrl).toBeNull();
        await silent(b);
      });
    }

    for (const how of ['only the date is saved yet', 'the answer is all done'] as const) for (const named of [true, false]) {
      it(`under 18 in the instant a show starts (${how}, Mux ${named ? 'names' : 'does not name'} the recording): ended, silent and no replay`, async () => {
        const b = await booked();
        await adult(b.userId);
        const birthDate = new Date(Date.UTC(year - 15, 4, 1));
        out.onSecondLook = how === 'only the date is saved yet'
          ? () => prisma.ageCheck.update({ where: { userId: b.userId }, data: { birthDate } })
          : () => correctBirthDate(b.userId, { year: year - 15, month: 5, day: 1 }, 'owner', true);
        await mux('video.live_stream.active', { id: b.key, ...(named && { active_asset_id: 'cut' }) });
        expect(out.onSecondLook).toBeNull(); // it did land there
        expect((await b.show()).status).toBe('ENDED');
        await silent(b);
        await mux('video.asset.ready', { id: 'cut', live_stream_id: b.key, playback_ids: [{ id: 'pb' }] });
        expect(await b.show()).toMatchObject({ status: 'ENDED', replayUrl: null });
      });
    }

    it('a genuine reconnect within 30 minutes clears the end, and tells nobody twice', async () => {
      const b = await booked();
      await adult(b.userId);
      await active(b.key);
      await vi.waitFor(() => expect(out.rung).toContain(b.fan));
      await prisma.stream.update({ where: { id: b.sid }, data: { status: 'ENDED', endedAt: minutes(20) } });
      out.rung = [];
      await active(b.key);
      expect(await b.show()).toMatchObject({ status: 'LIVE', endedAt: null });
      expect(out.rung).toEqual([]);
      // After a longer break the old end stays: it is a new live.
      await prisma.stream.update({ where: { id: b.sid }, data: { status: 'ENDED', endedAt: minutes(45) } });
      await active(b.key);
      expect((await b.show()).endedAt).not.toBeNull();
    });

    it('a dropped live with no birth date yet comes back with its start time and no old end', async () => {
      const b = await booked({ status: 'ENDED', startedAt: minutes(30), endedAt: minutes(5) });
      const { startedAt } = await b.show();
      await active(b.key);
      expect(await b.show()).toMatchObject({ status: 'LIVE', endedAt: null, startedAt });
    });

    it('a show turned away first does not cost them the "first live" alert later', async () => {
      const b = await booked();
      await active(b.key, 'early');
      await silent(b);
      await adult(b.userId);
      await active(b.key, 'real');
      await vi.waitFor(() => expect(out.rung).toContain(b.fan));
      const [d] = await prisma.notificationDelivery.findMany({ where: { userId: b.fan } });
      expect((d.data as any).first).toBe(true);
    });

    it('the sender itself refuses under 18, whoever calls it', async () => {
      const b = await booked({ status: 'LIVE', startedAt: new Date() });
      await prisma.ageCheck.create({ data: { userId: b.userId, birthDate: new Date(Date.UTC(year - 15, 4, 1)) } });
      await notifyCreatorLive(b.id, 'X', 'My show', b.sid);
      await silent(b);
    });
  });
});
