import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Every way on air and every way of getting a gift, through the real routes and
// a real Postgres. Same rule as the other *.db tests: a migrated throwaway LOCAL
// database only. Mux, LiveKit, Stripe, email and push are stand-ins.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, {
  LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long', LIVEKIT_WS_URL: 'wss://livekit.test',
  BROADCAST_LAYOUT: 'page', MUX_TOKEN_ID: 'x', MUX_TOKEN_SECRET: 'x', MUX_WEBHOOK_SECRET: 'whsec', STRIPE_SECRET_KEY: 'sk_test_x', PLUS_SALES_ENABLED: 'true',
});

const out = vi.hoisted(() => ({
  made: 0, off: [] as string[], on: [] as string[], muxDown: false, stopped: [] as string[], removed: [] as string[],
  checkouts: 0, refunds: [] as string[], sent: [] as string[], emails: [] as string[],
}));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({
  ...(await real<object>()),
  isMuxConfigured: () => true,
  createMuxLiveStream: async () => ({ muxStreamId: `mux_${Date.now()}_${++out.made}`, playbackId: 'pb', streamKey: 'sk', rtmpUrl: 'rtmp://x' }),
  completeMuxStream: async () => {},
  disableMuxStream: async (id: string) => { out.off.push(id); },
  enableMuxStream: async (id: string) => { if (out.muxDown) throw new Error('mux down'); out.on.push(id); },
}));
vi.mock('../../server/src/services/streaming/livekit', async (real) => ({
  ...(await real<object>()),
  peopleInRoom: async () => [], deleteRoom: async () => {}, showsGuests: async () => true, findLayoutPage: async () => null,
  removeFromRoom: async (_: string, id: string) => { out.removed.push(id); return true; },
  stopEgress: async (id: string) => { out.stopped.push(id); },
  startRtmpEgress: async () => 'eg_1',
  verifyPublisherTracks: async () => ({ hasAudio: true, hasVideo: true, publisherIdentity: 'h', trackCount: 2 }),
}));
vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (event: string, data: unknown) => { out.sent.push(JSON.stringify({ room, event, data })); } }) },
}));
vi.mock('../../server/src/services/pushNotifications', async (real) => ({
  ...(await real<object>()), sendPushToUser: async (_: string, p: unknown) => { out.sent.push(JSON.stringify(p)); },
}));
vi.mock('../../server/src/services/email', async (real) => ({
  ...(await real<object>()), sendModerationAlert: async () => {}, sendOwnerEmail: async (...a: unknown[]) => { out.emails.push(JSON.stringify(a)); },
}));
vi.mock('../../server/src/services/plus', async (real) => ({ ...(await real<object>()), isPlus: async () => true }));
const { FakeStripe } = vi.hoisted(() => ({
  FakeStripe: class {
    checkout = { sessions: { create: async () => { out.checkouts++; return { id: 'cs_1', url: 'https://pay.test' }; } } };
    prices = { list: async () => ({ data: ['bwm_plus_gift_1m', 'bwm_plus_gift_3m', 'bwm_plus_gift_12m'].map((k) => ({ id: k, lookup_key: k })) }) };
    refunds = { create: async (r: any) => { out.refunds.push(r.payment_intent); return {}; } };
  },
}));
// By path: the server has its own copy, and a mock by name would miss it.
vi.mock('../../server/node_modules/stripe/esm/stripe.esm.node.js', () => ({ default: FakeStripe }));

describe.skipIf(!isLocal)('birth date check (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { logger } = await import('../../server/src/utils/logger');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { ageStatus } = await import('../../server/src/services/ageCheck');
  const { closedAccountsChanged } = await import('../../server/src/services/closedAccounts');
  const { todayIn } = await import('../../server/src/utils/age');
  const { closePool, resolveExpiredPool } = await import('../../server/src/services/pools');
  const { openAllowedShows } = await import('../../server/src/services/birthDate');
  const { bumpMissedRecurringShows, rollRecurringShow } = await import('../../server/src/services/recurrence');
  const { notifyShowsStartingSoon } = await import('../../server/src/services/smartPush');
  const { claimPlusGrant, createPlusGrant, handleGiftStripeEvent } = await import('../../server/src/services/plusGifts');
  const routes = await Promise.all([
    ['age', 'ageRouter', '/age'], ['streams', 'streamRouter', '/streams'], ['suite', 'suiteRouter', '/streams'], ['livekit', 'livekitRouter', '/livekit'],
    ['threads', 'threadRouter', '/threads'], ['pools', 'poolRouter', '/pools'], ['memberships', 'membershipRouter', '/memberships'], ['plus', 'plusRouter', '/plus'],
    ['admin', 'adminRouter', '/admin'], ['users', 'userRouter', '/users'], ['moderation', 'moderationRouter', '/moderation'], ['auth', 'authRouter', '/auth'],
    ['creators', 'creatorRouter', '/creators'], ['calls', 'callRouter', '/calls'],
  ].map(async ([file, name, at]) => [at, ((await import(`../../server/src/routes/${file}.ts`)) as any)[name]] as const));
  const { muxWebhookRouter } = await import('../../server/src/routes/muxWebhook');

  let server: any;
  let n = 0;
  const logs: string[] = [];
  const roles = new Map<string, string>();
  type Role = 'VIEWER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
  const newUser = async (role: Role = 'VIEWER', threadBalance = 0) => {
    // Letters only, so a year can never turn up inside an id by chance.
    const id = `ac_${`${Date.now()}${++n}`.replace(/\d/g, (x) => 'abcdefghij'[+x])}`;
    roles.set(id, role);
    await prisma.user.create({ data: { id, role, threadBalance, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
    return id;
  };
  const newCreator = async () => {
    const userId = await newUser('CREATOR');
    return { userId, id: (await prisma.creatorProfile.create({ data: { userId, isOnboarded: true } })).id };
  };
  const newShow = (creatorId: string, data: object = {}) =>
    prisma.stream.create({ data: { creatorId, title: 'My show', muxStreamId: `mx_${Date.now()}_${++n}`, muxStreamKey: 'sk', ...data } });
  const req = async (method: string, as: string, path: string, body?: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt.sign({ userId: as, role: roles.get(as) }, env.JWT_SECRET)}` },
    });
    const text = await res.text();
    return { status: res.status, text, body: (text ? JSON.parse(text) : null) as any };
  };
  const post = (as: string, path: string, body: object = {}) => req('POST', as, path, body);
  const mux = async (type: string, data: object) => {
    const body = JSON.stringify({ id: `evt_${Date.now()}_${++n}`, type, data });
    const t = Math.floor(Date.now() / 1000);
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mux`, {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'mux-signature': `t=${t},v1=${createHmac('sha256', 'whsec').update(`${t}.${body}`).digest('hex')}` },
    });
    expect(res.status).toBe(200);
  };
  type Key = { muxStreamId: string | null };
  const goesActive = (show: Key, asset?: string) => mux('video.live_stream.active', { id: show.muxStreamId, ...(asset && { active_asset_id: asset }) });
  const goesIdle = (show: Key) => mux('video.live_stream.idle', { id: show.muxStreamId });
  const recorded = (show: Key, asset: string) => mux('video.asset.ready', { id: asset, live_stream_id: show.muxStreamId, playback_ids: [{ id: `play_${asset}` }] });
  const show = (id: string) => prisma.stream.findUniqueOrThrow({ where: { id } });
  const coins = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).threadBalance;
  const earned = async (id: string) => (await prisma.creatorProfile.findUniqueOrThrow({ where: { id } })).threadBalance;

  const ADULT = { year: 1990, month: 5, day: 1 };
  const thisYear = todayIn('UTC').year;
  const TEEN = { year: thisYear - 15, month: 5, day: 1 };
  const TEEN_MARKS = [`${TEEN.year}-05-01`, 'birthDate'];
  // The app as it is now: someone under 18 was told their account closes and said yes.
  const give = (as: string, date: object = ADULT) => post(as, '/age', { ...date, timeZone: 'America/New_York', closes: true });
  const CLOSED = { status: 403, body: { code: 'ACCOUNT_CLOSED' } };
  /** Owners are never closed, so one who answered before accounts closed is held to the older rules. */
  const ownerUnder18 = async (userId: string) => {
    await prisma.user.update({ where: { id: userId }, data: { role: 'ADMIN' } });
    await prisma.ageCheck.create({ data: { userId, birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
    closedAccountsChanged();
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    const app = express();
    app.use('/mux', muxWebhookRouter);
    app.use(express.json());
    for (const [at, router] of routes) app.use(at, router);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => { logs.push(JSON.stringify(a)); return logger; }) as any);
    }
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    // Other tests sweep the shows that are live, so leave none behind.
    await prisma.stream.updateMany({ where: { status: 'LIVE', creator: { userId: { in: [...roles.keys()] } } }, data: { status: 'ENDED' } });
    await prisma.$disconnect();
  });
  beforeEach(() => {
    Object.assign(out, { off: [], on: [], muxDown: false, stopped: [], removed: [], checkouts: 0, refunds: [], sent: [], emails: [] });
    logs.length = 0;
  });

  describe('giving a birth date', () => {
    it('an adult is asked once, and only the status comes back', async () => {
      const { userId } = await newCreator();
      const first = await give(userId);
      expect(first).toMatchObject({ status: 200, body: { status: 'adult' } });
      expect(first.text).toBe('{"status":"adult"}');
      expect((await post(userId, '/streams', { title: 'a' })).status).toBe(201);
      expect((await post(userId, '/streams', { title: 'b' })).status).toBe(201);
    });

    it('an under-18 answer stays, however often it is typed again', async () => {
      const { userId } = await newCreator();
      expect((await give(userId, TEEN)).body).toEqual({ status: 'under_18' });
      expect(await give(userId, ADULT)).toMatchObject(CLOSED);
      expect((await prisma.ageCheck.findUniqueOrThrow({ where: { userId } })).birthDate.getUTCFullYear()).toBe(TEEN.year);
    });

    it('says whether I have answered, to me only and never the date', async () => {
      const { userId } = await newCreator();
      expect((await req('GET', userId, '/age')).text).toBe('{"status":"not_given","onAir":false}');
      await give(userId, TEEN);
      expect(await req('GET', userId, '/age')).toMatchObject(CLOSED);
      const owner = await newCreator();
      await ownerUnder18(owner.userId);
      expect((await req('GET', owner.userId, '/age')).text).toBe('{"status":"under_18","onAir":false}');
      expect((await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/age`)).status).toBe(401);
    });

    it('two answers at the same moment save one', async () => {
      const { userId } = await newCreator();
      const all = await Promise.all([give(userId, TEEN), give(userId, ADULT), give(userId, TEEN)]);
      // One that arrives after a birthday under 18 is saved finds the account closed.
      expect(new Set(all.map((r) => (r.body.code === 'ACCOUNT_CLOSED' ? 'under_18' : r.body.status))).size).toBe(1);
      expect(await prisma.ageCheck.count({ where: { userId } })).toBe(1);
    });

    it.each([[{ year: 2001, month: 2, day: 30 }], [{ year: thisYear + 1, month: 1, day: 1 }], [{ year: thisYear - 122, month: 1, day: 1 }], [{ year: '1990', month: 5, day: 1 }], [{ month: 5, day: 1 }], [{}]])(
      'does not save %j', async (date) => {
        const { userId } = await newCreator();
        const r = await give(userId, date);
        expect(r).toMatchObject({ status: 400, body: { code: 'BIRTH_DATE_INVALID' } });
        expect(r.body.error.message).not.toMatch(/18|\d{4}/);
        expect(await ageStatus(userId)).toBe('not_given');
      },
    );

    it('goes by the date where they are, and opens by itself on the birthday', async () => {
      const { userId } = await newCreator();
      const today = todayIn('Pacific/Kiritimati');
      const born = { ...today, year: today.year - 18 };
      await prisma.ageCheck.create({ data: { userId, birthDate: new Date(Date.UTC(born.year, born.month - 1, born.day)), timeZone: 'Pacific/Kiritimati' } });
      expect(await ageStatus(userId)).toBe('adult');
      await prisma.ageCheck.update({ where: { userId }, data: { birthDate: new Date(Date.UTC(born.year, born.month - 1, born.day + 1)) } });
      expect(await ageStatus(userId)).toBe('under_18');
    });

    it('owners hear about an under-18 answer once, without the date', async () => {
      const owner = await newUser('ADMIN');
      const { userId } = await newCreator();
      await give(userId, TEEN);
      await give(userId, TEEN);
      await settle();
      const rows = await prisma.notification.findMany({ where: { userId: owner, type: 'owner_closed', body: { contains: `@${userId} ` } } });
      expect(rows).toHaveLength(1);
      const said = rows.map((r: any) => r.title + r.body + JSON.stringify(r.data)).join() + out.emails.join() + out.sent.join() + logs.join();
      expect(out.emails.join()).toContain('under 18');
      for (const mark of TEEN_MARKS) expect(said).not.toContain(mark);
      expect(said).not.toContain(String(TEEN.year));
      const adult = await newCreator();
      await give(adult.userId);
      await settle();
      expect(await prisma.notification.count({ where: { type: 'owner_closed', body: { contains: `@${adult.userId} ` } } })).toBe(0);
    });

    it('nothing in the account is changed, only who can open it', async () => {
      const { userId } = await newCreator();
      const row = () => prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { creatorProfile: true } });
      const before = await row();
      await give(userId, TEEN);
      expect(JSON.stringify(await row())).toBe(JSON.stringify(before));
      expect((await req('GET', userId, `/users/profile/${userId}`)).status).toBe(404);
    });
  });

  describe('signing up', () => {
    const signUp = (extra: object = {}) => {
      const name = `su_${`${Date.now()}${++n}`.replace(/\d/g, (x) => 'abcdefghij'[+x])}`;
      return req('POST', 'nobody', '/auth/register', { email: `${name}@test.local`, username: name, displayName: name, password: 'long-enough', ...extra }).then((r) => ({ ...r, name }));
    };
    const made = (username: string) => prisma.user.count({ where: { username } });
    beforeAll(settle); // owners are still being told about the accounts closed above
    const zone = { timeZone: 'America/New_York' };

    it('accepts an app that does not send one, and leaves it not given', async () => {
      const r = await signUp();
      expect(r.status).toBe(201);
      expect(await ageStatus(r.body.user.id)).toBe('not_given');
    });
    it('saves the birthday with the account, and never sends it back', async () => {
      const r = await signUp({ birthDate: { year: 1987, month: 11, day: 19, ...zone } });
      expect(r.status).toBe(201);
      expect(await ageStatus(r.body.user.id)).toBe('adult');
      expect(r.text).not.toMatch(/1987|birthDate/);
      expect((await prisma.ageCheck.findUniqueOrThrow({ where: { userId: r.body.user.id } })).timeZone).toBe(zone.timeZone);
    });
    it.each([[TEEN, 403, 'UNDER_18'], [{ year: thisYear - 3, month: 1, day: 1 }, 403, 'UNDER_18'], [{ year: thisYear - 115, month: 1, day: 1 }, 400, 'BIRTH_DATE_INVALID'],
      [{ year: 2001, month: 2, day: 30 }, 400, 'BIRTH_DATE_INVALID'], [{ year: '1990', month: 1, day: 1 }, 400, 'BIRTH_DATE_INVALID'], [null, 400, 'BIRTH_DATE_INVALID']])('makes no account for %j', async (date, status, code) => {
      const before = [logs.length, await prisma.ageCheck.count()];
      const r = await signUp({ birthDate: date && { ...date, ...zone } });
      expect([r.status, r.body.code]).toEqual([status, code]);
      expect(await made(r.name)).toBe(0);
      expect([logs.length, await prisma.ageCheck.count()]).toEqual(before);
      if (date) expect(r.text).not.toContain(String(date.year));
    });
    it('refuses someone who turns 18 tomorrow and takes them on the day', async () => {
      const today = todayIn(zone.timeZone);
      const next = new Date(Date.UTC(today.year - 18, today.month - 1, today.day + 1));
      expect((await signUp({ birthDate: { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), ...zone } })).status).toBe(403);
      expect((await signUp({ birthDate: { ...today, year: today.year - 18, ...zone } })).status).toBe(201);
    });
    it('makes no account when the birthday does not save, and does not log it', async () => {
      await prisma.$executeRawUnsafe('ALTER TABLE "AgeCheck" RENAME TO "AgeCheck_away"');
      const from = logs.length;
      const r = await signUp({ birthDate: { year: 1987, month: 11, day: 19 } }).finally(() => prisma.$executeRawUnsafe('ALTER TABLE "AgeCheck_away" RENAME TO "AgeCheck"'));
      expect(r.status).toBe(503);
      expect(await made(r.name)).toBe(0);
      expect(r.text + logs.slice(from).join()).not.toMatch(/1987/);
    });
  });

  describe('a likely slip', () => {
    const TODDLER = { year: thisYear - 3, month: 1, day: 1 };
    it.each([[TODDLER], [{ year: thisYear - 115, month: 1, day: 1 }]])('%j is not saved until they say it is right', async (date) => {
      const id = await newUser();
      const r = await give(id, date);
      expect([r.status, r.body.code]).toEqual([400, 'BIRTH_DATE_INVALID']);
      expect(await ageStatus(id)).toBe('not_given');
      expect((await give(id, ADULT)).body.status).toBe('adult');
    });
    it('someone who insists on being under 13 is under 18, and stays off air', async () => {
      const c = await newCreator();
      expect((await give(c.userId, { ...TODDLER, sure: true })).body.status).toBe('under_18');
      expect((await post(c.userId, '/streams', { title: 'x' })).status).toBe(403);
    });
  });

  it('says when someone is on air, so the app does not ask over a show', async () => {
    const c = await newCreator();
    expect((await req('GET', c.userId, '/age')).body).toEqual({ status: 'not_given', onAir: false });
    await newShow(c.id, { status: 'LIVE' });
    expect((await req('GET', c.userId, '/age')).body).toEqual({ status: 'not_given', onAir: true });
    // Their camera stopped and they opened the app again: the show is still on, so still not now.
    await prisma.stream.updateMany({ where: { creatorId: c.id }, data: { cameraGoneAt: new Date(), cameraCheckedAt: new Date() } });
    expect((await req('GET', c.userId, '/age')).body.onAir).toBe(true);
  });

  describe('ways on air', () => {
    // What each way answers, for a creator in each state.
    const ways: Record<string, (c: { userId: string; id: string }) => Promise<{ status: number; body: any }>> = {
      'starting a show': (c) => post(c.userId, '/streams', { title: 't' }),
      'booking a show': (c) => post(c.userId, '/streams', { title: 't', scheduledFor: new Date(Date.now() + 864e5).toISOString() }),
      'the browser camera pass': async (c) => post(c.userId, '/livekit/token', { streamId: (await newShow(c.id)).id }),
      'the go-live call': async (c) => post(c.userId, `/streams/${(await newShow(c.id)).id}/live`),
    };
    it.each(Object.keys(ways))('%s', async (way) => {
      const c = await newCreator();
      const before = out.made;
      const asked = await ways[way](c);
      expect(asked).toMatchObject({ status: 403, body: { code: 'BIRTH_DATE_NEEDED' } });
      expect(asked.body.error.message).toMatch(/birthday/); // what an older app shows
      expect(asked.body.error.message).not.toContain('18');
      expect(asked.body.error.message).toMatch(/open it again in a few minutes/); // true while the older app is still out
      expect(out.made).toBe(before);
      await give(c.userId);
      expect((await ways[way](c)).status).toBeLessThan(300);
      const teen = await newCreator();
      await give(teen.userId, TEEN);
      expect(await ways[way](teen)).toMatchObject(CLOSED);
      const owner = await newCreator();
      await ownerUnder18(owner.userId);
      expect(await ways[way](owner)).toMatchObject({ status: 403, body: { code: 'UNDER_18' } });
      expect(out.made).toBeLessThanOrEqual(before + 1);
    });

    it('streaming software: no birth date is turned away, told why, and let in after', async () => {
      const c = await newCreator();
      const s = await newShow(c.id, { scheduledFor: new Date(Date.now() + 6e5) });
      await goesActive(s);
      expect(await show(s.id)).toMatchObject({ status: 'SCHEDULED', startedAt: null });
      expect(out.off).toEqual([s.muxStreamId]);
      expect(await prisma.notification.findMany({ where: { userId: c.userId } })).toMatchObject([{ type: 'age_needed' }]);
      // Its few seconds of picture are not kept as a recording.
      await mux('video.asset.ready', { id: 'a', live_stream_id: s.muxStreamId, playback_ids: [{ id: 'p' }] });
      expect((await show(s.id)).replayUrl).toBeNull();
      await give(c.userId);
      expect(await prisma.notification.count({ where: { userId: c.userId } })).toBe(0); // not asked again
      expect(out.on).toEqual([s.muxStreamId]);
      await goesActive(s);
      expect((await show(s.id)).status).toBe('LIVE');
    });

    it('a key that could not be opened again is opened when they start the show', async () => {
      const c = await newCreator();
      const s = await newShow(c.id);
      await goesActive(s);
      out.muxDown = true;
      expect((await give(c.userId)).body).toEqual({ status: 'adult' });
      out.muxDown = false;
      expect((await post(c.userId, '/livekit/token', { streamId: s.id })).status).toBe(200);
      expect(out.on).toEqual([s.muxStreamId]);
      expect(await prisma.heldShow.count({ where: { userId: c.userId, closed: true } })).toBe(0);
    });

    it('streaming software: under 18 never goes live, and followers are not told', async () => {
      const c = await newCreator();
      const s = await newShow(c.id);
      await give(c.userId, TEEN);
      await goesActive(s);
      expect((await show(s.id)).status).toBe('SCHEDULED');
      expect(out.off).toEqual([s.muxStreamId]);
      expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: c.id } })).isLive).toBe(false);
    });

    it('a live already going is not cut off by a missing birth date', async () => {
      const c = await newCreator();
      const s = await newShow(c.id, { status: 'LIVE', startedAt: new Date(), livekitRoomName: `room_${c.id}`, livekitEgressId: 'e' });
      expect((await post(c.userId, '/livekit/token', { streamId: s.id })).status).toBe(200);
      expect((await post(c.userId, `/streams/${s.id}/live`)).status).toBe(200);
      expect((await post(c.userId, `/streams/${s.id}/suite/open`)).status).toBe(201);
      await goesActive(s);
      await mux('video.live_stream.idle', { id: s.muxStreamId }); // dropped for a minute
      await goesActive(s);
      expect((await show(s.id)).status).toBe('LIVE');
      expect(out.off).toEqual([]);
      expect((await post(c.userId, `/streams/${s.id}/end`)).body.stream.status).toBe('ENDED');
    });

    // A key from a show that ended by itself still works, so an old show can be the one turned away.
    const ago = (ms: number) => new Date(Date.now() - ms);
    const aired = { startedAt: ago(864e5), endedAt: ago(8e7) };
    const GOOD = 'https://stream.mux.com/good.m3u8';
    for (const who of ['under 18', 'no birth date']) for (const status of ['ENDED', 'ARCHIVED'] as const) for (const named of [true, false]) {
      it(`what was turned away is never a replay (${who}, ${status}, Mux ${named ? 'names' : 'does not name'} the recording)`, async () => {
        const c = await newCreator();
        const fan = await newUser();
        if (who === 'under 18') await give(c.userId, TEEN);
        const s = await newShow(c.id, { status, ...aired, replayUrl: status === 'ARCHIVED' ? GOOD : null });
        await goesActive(s, named ? 'away' : undefined);
        await recorded(s, 'away');
        expect(await show(s.id)).toMatchObject({ status, replayUrl: status === 'ARCHIVED' ? GOOD : null });
        expect((await req('GET', fan, `/streams/${s.id}`)).text).not.toContain('play_away');
      });
    }

    it('what was turned away is not a replay when it is ready after the answer, and the real recordings are kept', async () => {
      const c = await newCreator();
      const s = await newShow(c.id, { status: 'ENDED', ...aired });
      await goesActive(s, 'away');
      await recorded(s, 'real'); // of the show before, ready late
      expect(await show(s.id)).toMatchObject({ status: 'ARCHIVED', replayUrl: expect.stringContaining('play_real') });
      await give(c.userId);
      await recorded(s, 'away');
      expect((await show(s.id)).replayUrl).toContain('play_real');
      await goesActive(s, 'next');
      await goesIdle(s);
      await recorded(s, 'next');
      expect(await show(s.id)).toMatchObject({ status: 'ARCHIVED', replayUrl: expect.stringContaining('play_next') });
    });

    it.each(['ENDED', 'ARCHIVED'] as const)('streaming software: a used key (%s) works again after an adult answer', async (status) => {
      const c = await newCreator();
      const s = await newShow(c.id, { status, ...aired });
      await goesActive(s);
      expect(out.off).toEqual([s.muxStreamId]);
      await give(c.userId);
      expect(out.on).toEqual([s.muxStreamId]);
      await goesActive(s);
      expect((await show(s.id)).status).toBe('LIVE');
    });

    it('the key of a show its creator ended is not opened again', async () => {
      const c = await newCreator();
      const s = await newShow(c.id);
      await goesActive(s);
      expect((await post(c.userId, `/streams/${s.id}/end`)).status).toBe(200);
      await give(c.userId);
      expect(out.on).toEqual([]);
    });

    it('a dropped live may come back once its recording is ready, for ten minutes', async () => {
      const c = await newCreator();
      const s = await newShow(c.id, { status: 'LIVE', startedAt: ago(36e5) });
      await goesIdle(s);
      await recorded(s, 'part1');
      expect((await show(s.id)).status).toBe('ARCHIVED');
      await goesActive(s);
      expect((await show(s.id)).status).toBe('LIVE');
      expect(out.off).toEqual([]);
      await goesIdle(s);
      await recorded(s, 'part2');
      await prisma.stream.update({ where: { id: s.id }, data: { endedAt: ago(11 * 6e4) } });
      await goesActive(s);
      expect((await show(s.id)).status).toBe('ARCHIVED');
    });

    it('coming back does not start the clock again, so one live cannot go on for ever without an answer', async () => {
      const c = await newCreator();
      const startedAt = ago(11 * 36e5);
      const s = await newShow(c.id, { status: 'LIVE', startedAt });
      for (let i = 0; i < 3; i++) { await goesIdle(s); await goesActive(s); }
      expect(await show(s.id)).toMatchObject({ status: 'LIVE', startedAt });
      await prisma.stream.update({ where: { id: s.id }, data: { startedAt: ago(13 * 36e5) } });
      await goesActive(s); // still going: not cut off
      expect((await show(s.id)).status).toBe('LIVE');
      await goesIdle(s);
      await goesActive(s);
      expect((await show(s.id)).status).toBe('ENDED');
      expect(out.off).toEqual([s.muxStreamId]);
      const adult = await newCreator();
      await give(adult.userId);
      const theirs = await newShow(adult.id, { status: 'ENDED', ...aired });
      await goesActive(theirs);
      expect((await show(theirs.id)).startedAt!.getTime()).toBeGreaterThan(Date.now() - 6e4);
    });

    it.each(['the go-live call', 'nothing but time'])('turning 18 opens a closed key (%s)', async (how) => {
      const c = await newCreator();
      await give(c.userId, TEEN);
      const s = await newShow(c.id);
      await goesActive(s);
      await openAllowedShows();
      expect(out.on).not.toContain(s.muxStreamId);
      await prisma.ageCheck.update({ where: { userId: c.userId }, data: { birthDate: new Date('1990-05-01') } });
      closedAccountsChanged(); // noticed within seconds; no need to wait here
      if (how === 'the go-live call') expect((await post(c.userId, `/streams/${s.id}/live`)).status).toBe(200);
      else await openAllowedShows();
      expect(out.on).toEqual([s.muxStreamId]);
      expect(await prisma.heldShow.count({ where: { userId: c.userId, closed: true } })).toBe(0);
    });

    it('a weekly show ended by a mistaken answer gets its next date, and its people, when an owner corrects it', async () => {
      const c = await newCreator();
      const [owner, fan] = [await newUser('ADMIN'), await newUser()];
      const weekly = { recurrenceRule: 'weekly', scheduledFor: ago(36e5) };
      const old = await newShow(c.id, { title: 'Given up', status: 'ENDED', ...aired, ...weekly }); // before the answer: stays over
      const s = await newShow(c.id, { title: 'Thursdays', status: 'LIVE', startedAt: new Date(), ...weekly });
      await prisma.streamRsvp.create({ data: { streamId: s.id, userId: fan } });
      await give(c.userId, TEEN);
      await settle();
      const next = () => prisma.stream.findMany({ where: { creatorId: c.id, status: 'SCHEDULED' } });
      expect(await next()).toEqual([]);
      for (let i = 0; i < 2; i++) expect((await req('PUT', owner, `/admin/users/${c.userId}/birth-date`, ADULT)).body).toEqual({ ageStatus: 'adult' });
      const shows = await next();
      expect(shows).toMatchObject([{ title: 'Thursdays' }]);
      expect(await prisma.streamRsvp.count({ where: { streamId: shows[0].id, userId: fan } })).toBe(1);
      expect((await show(old.id)).status).toBe('ENDED');
    });

    it('saying under 18 while live ends the live', async () => {
      const c = await newCreator();
      const s = await newShow(c.id, { status: 'LIVE', startedAt: new Date(), livekitRoomName: `room_${c.id}`, livekitEgressId: 'eg_x' });
      await give(c.userId, TEEN);
      expect((await show(s.id)).status).toBe('ENDED');
      expect(out.off).toEqual([s.muxStreamId]);
      expect(out.stopped).toEqual(['eg_x']);
      expect((await post(c.userId, '/livekit/token', { streamId: s.id })).status).toBe(403);
    });

    it('booked shows are kept; under 18, they stop moving on and stop calling people in', async () => {
      const [open, teen] = [await newCreator(), await newCreator()];
      await give(teen.userId, TEEN);
      const fan = await newUser();
      const past = new Date(Date.now() - 3 * 36e5);
      const [a, b] = await Promise.all([open, teen].map((c) => newShow(c.id, { recurrenceRule: 'weekly', scheduledFor: past })));
      await bumpMissedRecurringShows();
      expect((await show(a.id)).scheduledFor!.getTime()).toBeGreaterThan(Date.now());
      expect((await show(b.id)).scheduledFor).toEqual(past);
      const soon = await Promise.all([open, teen].map((c) => newShow(c.id, { scheduledFor: new Date(Date.now() + 12.5 * 6e4) })));
      await prisma.streamRsvp.createMany({ data: soon.map((s) => ({ streamId: s.id, userId: fan })) });
      await notifyShowsStartingSoon();
      const told = await prisma.notification.findMany({ where: { userId: fan } });
      expect(told.map((t: any) => t.data.streamId)).toEqual([soon[0].id]);
      const done = await Promise.all([open, teen].map((c) => newShow(c.id, { title: 'Weekly', status: 'ENDED', recurrenceRule: 'weekly', scheduledFor: past })));
      for (const s of done) await rollRecurringShow(s.id);
      const next = (c: { id: string }) => prisma.stream.count({ where: { creatorId: c.id, title: 'Weekly', status: 'SCHEDULED' } });
      expect([await next(open), await next(teen)]).toEqual([1, 0]);
    });
  });

  describe('on camera as a guest', () => {
    let host: { userId: string; id: string };
    let s: { id: string };
    const suite = (as: string, action: string, body?: object) => post(as, `/streams/${s.id}/suite/${action}`, body);
    beforeEach(async () => {
      host = await newCreator();
      await give(host.userId);
      s = await newShow(host.id, { status: 'LIVE', startedAt: new Date() });
      expect((await suite(host.userId, 'open')).status).toBe(201);
    });

    it('a guest is asked when they say yes, and the invite waits', async () => {
      const guest = await newUser();
      expect((await suite(host.userId, 'invite', { userIds: [guest] })).status).toBe(200);
      expect(await suite(guest, 'respond', { accept: true })).toMatchObject({ status: 403, body: { code: 'BIRTH_DATE_NEEDED' } });
      await give(guest);
      expect((await suite(guest, 'respond', { accept: true })).body.accepted).toBe(true);
      expect((await suite(guest, 'join-token')).status).toBe(200);
    });

    it('someone under 18 can be neither invited nor let in, and the host is not told why', async () => {
      const guest = await newUser();
      await suite(host.userId, 'invite', { userIds: [guest] });
      await suite(guest, 'respond', { accept: false });
      await give(guest, TEEN);
      const ask = async (id: string) => [await suite(host.userId, 'invite', { userIds: [id] }), await suite(host.userId, 'invite-by-username', { username: id })].map((r) => r.text);
      const [byId, byName] = await ask(guest);
      expect(byName).toBe((await ask('nobody_at_all'))[1]);
      for (const text of [byId, byName]) {
        expect(text).toMatch(/isn't here any more|not found/);
        expect(text).not.toMatch(/18|\bage\b|birth/i);
      }
      await prisma.suiteInvite.updateMany({ where: { userId: guest }, data: { status: 'PENDING', expiresAt: new Date(Date.now() + 6e4) } });
      expect(await suite(guest, 'respond', { accept: true })).toMatchObject(CLOSED);
      await prisma.suiteInvite.updateMany({ where: { userId: guest }, data: { status: 'ACCEPTED', joinedAt: new Date() } });
      expect(await suite(guest, 'join-token')).toMatchObject(CLOSED);
    });

    it('a guest on camera from before stays and may reconnect; one who says under 18 goes off', async () => {
      const guest = await newUser();
      await suite(host.userId, 'invite', { userIds: [guest] });
      await prisma.suiteInvite.updateMany({ where: { userId: guest }, data: { status: 'ACCEPTED' } });
      expect(await suite(guest, 'join-token')).toMatchObject({ status: 403, body: { code: 'BIRTH_DATE_NEEDED' } });
      await prisma.suiteInvite.updateMany({ where: { userId: guest }, data: { joinedAt: new Date() } });
      expect((await suite(guest, 'join-token')).status).toBe(200);
      await give(guest, TEEN);
      expect(out.removed).toEqual([guest]);
      expect((await prisma.suiteInvite.findFirstOrThrow({ where: { userId: guest } })).status).toBe('REMOVED');
      expect((await show(s.id)).status).toBe('LIVE');
    });
  });

  describe('gifts', () => {
    const NEUTRAL = { status: 400, body: { code: 'CREATOR_NOT_READY', error: { message: 'This creator can’t receive gifts yet.' } } };
    const neutral = (r: { text: string }) => expect(r.text).not.toMatch(/18|birth|\bage\b|minor|young/i);
    /** A creator with a live room. `teen` answered; the other never did. */
    const room = async (teen: boolean) => {
      const c = await newCreator();
      if (teen) await ownerUnder18(c.userId);
      return { ...c, live: await newShow(c.id, { status: 'LIVE', startedAt: new Date() }) };
    };

    it.each(['live', 'profile', 'reel', 'dm', 'replay'])('%s gifts: refused before any charge under 18, as before with no birth date', async (surface) => {
      const [teen, open] = [await room(true), await room(false)];
      const fan = await newUser('VIEWER', 1000);
      const send = (c: typeof teen) => post(fan, '/threads/gift', {
        giftType: 'crown', surface, ...(surface === 'live' || surface === 'replay' ? { streamId: c.live.id } : { creatorId: c.id }), attemptId: `attempt-${c.id}`,
      });
      const refused = await send(teen);
      expect(refused).toMatchObject(NEUTRAL);
      neutral(refused);
      expect([await coins(fan), await earned(teen.id), await prisma.gift.count({ where: { creatorId: teen.id } })]).toEqual([1000, 0, 0]);
      expect((await send(open)).status).toBe(200);
      expect([await coins(fan), await earned(open.id)]).toEqual([500, 500]);
    });

    it('is refused even without enough coins, so nobody buys coins for nothing', async () => {
      const teen = await room(true);
      expect(await post(await newUser(), '/threads/gift', { giftType: 'crown', streamId: teen.live.id })).toMatchObject(NEUTRAL);
    });

    it('a gift that went through before the answer is kept, and asking again repeats its answer', async () => {
      const c = await room(false);
      const fan = await newUser('VIEWER', 1000);
      const send = () => post(fan, '/threads/gift', { giftType: 'crown', streamId: c.live.id, attemptId: 'attempt-1' });
      await send();
      await give(c.userId, TEEN);
      expect(await send()).toMatchObject({ status: 200, body: { duplicate: true, balance: 500 } });
      expect(await earned(c.id)).toBe(500);
    });

    const club = async (c: { id: string }, balance = 1000) => {
      const id = await newUser('VIEWER', balance);
      await prisma.fanClubMember.create({ data: { creatorId: c.id, userId: id } });
      return id;
    };

    it('club pools: cannot be opened or chipped into under 18', async () => {
      const teen = await room(true);
      const fan = await club(teen);
      const opened = await post(fan, '/pools', { streamId: teen.live.id, giftType: 'crown' });
      expect(opened).toMatchObject(NEUTRAL);
      neutral(opened);
      const c = await room(false);
      const other = await club(c);
      const { pool } = (await post(other, '/pools', { streamId: c.live.id, giftType: 'crown' })).body;
      await ownerUnder18(c.userId);
      expect(await post(other, `/pools/${pool.id}/chip`, { threads: 100 })).toMatchObject(NEUTRAL);
      expect(await coins(other)).toBe(1000);
      await closePool(pool.id, other);
    });

    it.each(['full', 'short, sent anyway'])('club pools: one that was filling pays everyone back (%s)', async (kind) => {
      const c = await room(false);
      const fan = await club(c);
      const { pool } = (await post(fan, '/pools', { streamId: c.live.id, giftType: 'crown', sendPartial: true })).body;
      expect((await post(fan, `/pools/${pool.id}/chip`, { threads: 200 })).body.balance).toBe(800);
      await prisma.ageCheck.create({ data: { userId: c.userId, birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
      if (kind === 'full') await prisma.giftPool.update({ where: { id: pool.id }, data: { target: 200 } });
      await prisma.giftPool.update({ where: { id: pool.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await resolveExpiredPool(pool.id);
      expect([await coins(fan), await earned(c.id), await prisma.gift.count({ where: { creatorId: c.id } })]).toEqual([1000, 0, 0]);
      expect((await prisma.giftPool.findUniqueOrThrow({ where: { id: pool.id } })).status).toBe('CLOSED');
    });

    it('club pools: still fire with no birth date', async () => {
      const c = await room(false);
      const fan = await club(c);
      const { pool } = (await post(fan, '/pools', { streamId: c.live.id, giftType: 'crown' })).body;
      expect((await post(fan, `/pools/${pool.id}/chip`, { threads: 500 })).body).toMatchObject({ fired: true, balance: 500 });
      expect(await earned(c.id)).toBe(500);
    });

    it('gifted memberships: no payment page for a creator or a receiver under 18', async () => {
      const [teen, open] = [await room(true), await room(false)];
      const [buyer, fan] = [await newUser(), await newUser()];
      for (const c of [teen, open]) await prisma.creatorTier.create({ data: { creatorId: c.id, name: 'VIP', priceCents: 500 } as any });
      const buy = (creatorId: string, recipientUserId: string) => post(buyer, '/memberships/gift', { creatorId, recipientUserId, tierName: 'VIP', months: 1 });
      const refused = await buy(teen.id, fan);
      expect(refused).toMatchObject(NEUTRAL);
      const toTeen = await buy(open.id, teen.userId);
      expect(toTeen).toMatchObject({ status: 403, body: { code: 'BLOCKED' } });
      [refused, toTeen].forEach(neutral);
      expect(out.checkouts).toBe(0);
      expect((await buy(open.id, fan)).status).toBe(200);
      expect(out.checkouts).toBe(1);
    });

    it('gifted Plus: no payment page, and a code cannot be opened but is not used up', async () => {
      const teen = await room(true);
      const [buyer, fan] = [await newUser(), await newUser()];
      const refused = await post(buyer, '/plus/gift', { recipientUserId: teen.userId, months: 1 });
      expect(refused).toMatchObject({ status: 403, body: { code: 'BLOCKED' } });
      neutral(refused);
      expect(out.checkouts).toBe(0);
      const grant = await createPlusGrant({ granterId: buyer, months: 1, provider: 'APPLE_IAP', paymentRef: `apple_${++n}_${Date.now()}` });
      expect((await post(teen.userId, `/plus/claim/${grant.claimCode}`)).status).toBe(403);
      expect(await coins(teen.userId)).toBe(0);
      expect((await claimPlusGrant(grant.claimCode, fan)).plus).toBe(true);
    });

    it('a payment page opened before the account closed and paid after: nothing is delivered or refunded, and an owner is told once', async () => {
      const c = await room(false);
      const [buyer, fan, owner] = [await newUser(), await newUser(), await newUser('ADMIN')];
      const event = (kind: string, id: string) => ({
        type: 'checkout.session.completed',
        data: { object: { id, mode: 'payment', payment_status: 'paid', payment_intent: `pi_${id}`, amount_total: 500, metadata: { kind, granterId: buyer, creatorId: c.id, tierName: 'VIP', months: '1', recipientUserId: kind === 'plus_gift' ? c.userId : fan } } },
      }) as any;
      const early = `cs_early_${c.id}`;
      const stripe = new FakeStripe() as any;
      await handleGiftStripeEvent(event('seat_gift', early), stripe);
      const [before] = await prisma.creatorEarning.findMany({ where: { creatorId: c.id } });
      await give(c.userId, TEEN);
      for (const [kind, id] of [['seat_gift', `cs_seat_${c.id}`], ['plus_gift', `cs_plus_${c.id}`]]) expect(await handleGiftStripeEvent(event(kind, id), stripe)).toBe(true);
      for (const id of [early, `cs_seat_${c.id}`]) await handleGiftStripeEvent(event('seat_gift', id), stripe); // Stripe repeats itself
      expect(out.refunds).toEqual([]);
      const held = await prisma.notification.findMany({ where: { userId: owner, type: 'owner_gift_held' }, orderBy: { createdAt: 'asc' } });
      expect(held).toHaveLength(2);
      expect(held[0].body).toContain(`@${buyer} paid $5.00`);
      expect(held[0].body).toContain(`cs_seat_${c.id}`);
      expect(await prisma.plusGrant.count({ where: { recipientUserId: c.userId } })).toBe(0);
      expect(await prisma.creatorEarning.findMany({ where: { creatorId: c.id } })).toEqual([before]);
      const told = await prisma.notification.findMany({ where: { userId: buyer, title: "Your gift wasn't delivered" } });
      expect(told).toHaveLength(2);
      neutral({ text: told[0].body });
    });

    it('for staff, whose accounts never close, a gift paid after the answer still goes back, once', async () => {
      const c = await room(false);
      const [buyer, fan] = [await newUser(), await newUser()];
      await prisma.user.update({ where: { id: c.userId }, data: { role: 'ADMIN' } });
      await prisma.ageCheck.upsert({ where: { userId: c.userId }, create: { userId: c.userId, birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) }, update: { birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
      const event = (kind: string, id: string) => ({
        type: 'checkout.session.completed',
        data: { object: { id, mode: 'payment', payment_status: 'paid', payment_intent: `pi_${id}`, amount_total: 500, metadata: { kind, granterId: buyer, creatorId: c.id, tierName: 'VIP', months: '1', recipientUserId: fan } } },
      }) as any;
      expect(await handleGiftStripeEvent(event('seat_gift', `cs_staff_${c.id}`), new FakeStripe() as any)).toBe(true);
      expect(out.refunds).toEqual([`pi_cs_staff_${c.id}`]);
      await expect(handleGiftStripeEvent(event('seat_gift', `cs_none_${c.id}`), null)).rejects.toThrow(/refund it in Stripe/);
    });
  });

  describe('owners', () => {
    const list = (as: string, who: string) => req('GET', as, `/admin/users?search=${who}`);
    it('see the status, never the date; moderators see neither', async () => {
      const [owner, mod] = [await newUser('ADMIN'), await newUser('MODERATOR')];
      const [a, b, c] = [await newCreator(), await newCreator(), await newCreator()];
      await give(b.userId);
      await give(c.userId, TEEN);
      const seen = await Promise.all([a, b, c].map((x) => list(owner, x.userId)));
      expect(seen.map((r) => r.body.users[0].ageStatus)).toEqual(['not_given', 'adult', 'under_18']);
      for (const r of seen) for (const mark of TEEN_MARKS) expect(r.text).not.toContain(mark);
      expect((await list(mod, c.userId)).text).not.toContain('ageStatus');
    });

    it('only an owner can correct a birth date, and that opens or closes things', async () => {
      const [owner, mod] = [await newUser('ADMIN'), await newUser('MODERATOR')];
      const c = await newCreator();
      const s = await newShow(c.id);
      await give(c.userId, TEEN);
      await goesActive(s);
      const fix = (as: string, date: object) => req('PUT', as, `/admin/users/${c.userId}/birth-date`, date);
      expect((await fix(mod, ADULT)).status).toBe(403);
      expect((await fix(c.userId, ADULT)).status).toBe(403);
      expect((await fix(owner, { year: 2001, month: 2, day: 30 })).status).toBe(400);
      expect(await ageStatus(c.userId)).toBe('under_18');
      const fixed = await fix(owner, ADULT);
      expect(fixed.text).toBe('{"ageStatus":"adult"}');
      expect(out.on).toEqual([s.muxStreamId]);
      expect((await post(c.userId, '/streams', { title: 't' })).status).toBe(201);
      expect(await prisma.ageCheck.findUniqueOrThrow({ where: { userId: c.userId } })).toMatchObject({ correctedById: owner });
      await prisma.stream.update({ where: { id: s.id }, data: { status: 'LIVE' } });
      expect(await fix(owner, TEEN)).toMatchObject({ status: 400, body: { code: 'BIRTH_DATE_INVALID', closes: true } });
      expect(await ageStatus(c.userId)).toBe('adult');
      expect((await fix(owner, { ...TEEN, closes: true })).body).toEqual({ ageStatus: 'under_18' });
      expect((await show(s.id)).status).toBe('ENDED');
    });
  });

  describe('privacy', () => {
    it('the date is in no answer about a creator, no socket message, notification or log line', async () => {
      const c = await newCreator();
      const fan = await newUser();
      const born = { year: 1987, month: 11, day: 19 };
      await give(c.userId, born);
      const s = (await post(c.userId, '/streams', { title: 't' })).body.stream;
      await goesActive(s);
      const answers = await Promise.all([
        req('GET', fan, `/users/profile/${c.userId}`), req('GET', fan, '/streams?status=LIVE&limit=100'), req('GET', fan, `/streams/${s.id}`),
        req('GET', fan, '/creators'), req('GET', c.userId, '/auth/me'), req('GET', fan, `/creators/${c.userId}/gift-wall`), post(fan, '/auth/nothing'),
      ].map((p) => p.catch(() => ({ text: '' }))));
      await settle();
      const all = answers.map((r) => r.text).join() + out.sent.join() + out.emails.join() + logs.join()
        + (await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 50 })).map((r: any) => r.title + r.body + JSON.stringify(r.data)).join();
      for (const mark of ['1987', 'birthDate', 'ageStatus', 'ageCheck']) expect(all).not.toContain(mark);
    });

    it('a database failure while saving says nothing about the date', async () => {
      const c = await newCreator();
      const spy = vi.spyOn(prisma.ageCheck, 'createMany').mockRejectedValueOnce(new Error('birthDate: 1987-11-19'));
      const r = await give(c.userId, { year: 1987, month: 11, day: 19 });
      spy.mockRestore();
      expect(r.status).toBe(503);
      expect(r.text + logs.join()).not.toContain('1987');
    });

    it.each(['/users/me', '/moderation/account'])('is deleted with the account (%s)', async (path) => {
      const c = await newCreator();
      await give(c.userId);
      expect((await req('DELETE', c.userId, path, { confirm: 'DELETE' })).status).toBe(200);
      expect(await prisma.ageCheck.count({ where: { userId: c.userId } })).toBe(0);
      expect((await give(c.userId)).status).toBe(401);
    });

    it('is deleted when an owner removes the account', async () => {
      const owner = await newUser('ADMIN');
      const c = await newCreator();
      await give(c.userId, TEEN);
      expect((await req('DELETE', owner, `/admin/users/${c.userId}`)).status).toBe(200);
      expect(await prisma.ageCheck.count({ where: { userId: c.userId } })).toBe(0);
    });
  });
});
