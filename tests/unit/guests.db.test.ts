import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Needs a real Postgres: places are counted under a lock.
// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, { LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long', LIVEKIT_WS_URL: 'wss://livekit.test', BROADCAST_LAYOUT: 'page' });

// LiveKit itself is a stand-in: who is in which room, and what was asked of it.
const lk = vi.hoisted(() => ({
  room: new Set<string>(), removed: [] as string[], deleted: [] as string[], stopped: [] as string[],
  started: [] as (string | null)[], down: false, page: true, stuck: false,
}));
vi.mock('../../server/src/services/streaming/livekit', async (real) => ({
  ...(await real<object>()),
  peopleInRoom: async () => (lk.down ? null : [...lk.room]),
  removeFromRoom: async (_: string, id: string) => { lk.removed.push(id); lk.room.delete(id); return true; },
  deleteRoom: async (room: string) => { lk.deleted.push(room); lk.room.clear(); },
  stopEgress: async (id: string) => { lk.stopped.push(id); },
  startRtmpEgress: async (_r: string, _u: string, _k: string, page: string | null = null) => `eg_${lk.started.push(page)}`,
  egressIsStuck: async () => lk.stuck,
  showsGuests: async () => { if (lk.down) throw new Error('down'); return lk.page; },
}));
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/email', async (real) => ({ ...(await real<object>()), sendModerationAlert: async () => {} }));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({ ...(await real<object>()), isMuxConfigured: () => false }));

describe.skipIf(!isLocal)('guests on camera (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { suiteRouter } = await import('../../server/src/routes/suite');
  const { streamRouter, fallBackToGrid } = await import('../../server/src/routes/streams');
  const { moderationRouter } = await import('../../server/src/routes/moderation');
  const { sweepGuests } = await import('../../server/src/services/suite/guests');
  const { errorHandler } = await import('../../server/src/middleware/error');

  let server: any;
  let n = 0;
  let host: string;
  let show: string;
  let creatorId: string;
  let g: string[];
  const roles = new Map<string, string>();
  const newUser = async (role: 'VIEWER' | 'CREATOR' | 'ADMIN' = 'VIEWER') => {
    const id = `gc_${Date.now()}_${++n}`;
    roles.set(id, role);
    await prisma.user.create({ data: { id, role, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
    await prisma.ageCheck.create({ data: { userId: id, birthDate: new Date('1990-05-01') } });
    return id;
  };
  const post = async (as: string, path: string, body: object = {}) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt.sign({ userId: as, role: roles.get(as) }, env.JWT_SECRET)}` },
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const suite = (as: string, action: string, body?: object) => post(as, `/streams/${show}/suite/${action}`, body);
  const invite = (...userIds: string[]) => suite(host, 'invite', { userIds });
  const accept = (id: string) => suite(id, 'respond', { accept: true });
  /** Invited, said yes, and connected. */
  const bringOn = async (id: string) => {
    await invite(id);
    await accept(id);
    const pass = await suite(id, 'join-token');
    lk.room.add(id);
    return pass;
  };
  const state = async (id: string) =>
    (await prisma.suiteInvite.findFirst({ where: { userId: id, suite: { streamId: show } } }))?.status;
  const session = () => prisma.suiteSession.findUniqueOrThrow({ where: { streamId: show } });
  const block = (a: string, b: string) => prisma.userBlock.create({ data: { blockerId: a, blockedId: b } });

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/streams', streamRouter);
    app.use('/streams', suiteRouter);
    app.use('/moderation', moderationRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.suiteSession.deleteMany({}); // the sweep looks at every show
    host = await newUser('CREATOR');
    g = await Promise.all([1, 2, 3, 4].map(() => newUser()));
    creatorId = (await prisma.creatorProfile.create({ data: { userId: host } })).id;
    show = (await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } })).id;
    await prisma.stream.update({ where: { id: show }, data: { livekitRoomName: show, livekitEgressId: 'eg_live' } });
    Object.assign(lk, { room: new Set([host]), removed: [], deleted: [], stopped: [], started: [], down: false, page: true, stuck: false });
    expect((await suite(host, 'open')).status).toBe(201);
  });

  it('offers the host guests only while shows go out through our page', async () => {
    const offered = async () => (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/streams/${show}/suite/status`)).json() as any).guestsOnCamera;
    expect(await offered()).toBe(true);
    env.BROADCAST_LAYOUT = 'grid';
    try { expect(await offered()).toBe(false); } finally { env.BROADCAST_LAYOUT = 'page'; }
  });

  describe('who gets a place', () => {
    it('gives an accepted guest a camera and mic pass for the show itself', async () => {
      const { status, body } = await bringOn(g[0]);
      expect(status).toBe(200);
      expect(body).toMatchObject({ room: show, role: 'selected_guest', wsUrl: 'wss://livekit.test' });
      const pass = jwt.decode(body.token) as any;
      expect(pass.sub).toBe(g[0]);
      expect(pass.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
      expect(pass.video).toEqual({
        room: show, roomJoin: true, canPublish: true, canPublishSources: ['camera', 'microphone'], canPublishData: false, canSubscribe: true,
      });
    });

    it('refuses anyone not invited, not yet accepted, or who said no', async () => {
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      await invite(g[0]);
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      await suite(g[0], 'respond', { accept: false });
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      expect((await accept(g[0])).status).toBe(400);
    });

    it('never gives the host a second pass: that would cut off their own show', async () => {
      const r = await suite(host, 'join-token');
      expect(r.status).toBe(409);
      expect(r.body.token).toBeUndefined();
      expect((await invite(host)).status).toBe(400);
      expect((await suite(host, 'remove-guest', { userId: host })).status).toBe(400);
      expect(lk.removed).toEqual([]);
    });

    it('holds at most three places, open invites included', async () => {
      expect((await invite(...g.slice(0, 3))).status).toBe(200);
      expect((await invite(g[3])).status).toBe(409);
      expect((await suite(host, 'invite-by-username', { username: g[3] })).status).toBe(409);
      await prisma.suiteInvite.updateMany({ where: { userId: g[2] }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await invite(g[3])).status).toBe(200);
      expect((await accept(g[2])).status).toBe(400); // too late
    });

    it('counts right when invites arrive together', async () => {
      const all = await Promise.all(g.map((id) => invite(id)));
      expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 409]);
      const [a, b] = await Promise.all([accept(g[0]), accept(g[0])]);
      expect([a.status, b.status].every((s) => s === 200 || s === 404)).toBe(true);
      expect(await prisma.suiteInvite.count({ where: { suite: { streamId: show } } })).toBe(3);
    });

    it('asking again does not knock a guest off camera, or ring them twice', async () => {
      await bringOn(g[0]);
      expect((await invite(g[0])).status).toBe(200);
      expect(await state(g[0])).toBe('ACCEPTED');
      expect(await prisma.notification.count({ where: { userId: g[0] } })).toBe(1);
    });

    it('a members show takes members only', async () => {
      await prisma.stream.update({ where: { id: show }, data: { streamType: 'PREMIUM' } });
      expect((await invite(g[0])).status).toBe(403);
      const tier = await prisma.creatorTier.create({ data: { creatorId, name: 'VIP', priceCents: 500 } as any });
      await prisma.fanSubscription.create({ data: { userId: g[0], creatorId, tierId: tier.id, status: 'ACTIVE', provider: 'STRIPE' } as any });
      expect((await bringOn(g[0])).status).toBe(200);
      await prisma.fanSubscription.updateMany({ where: { userId: g[0] }, data: { status: 'CANCELED' } });
      expect((await suite(g[0], 'join-token')).status).toBe(403);
    });

    it('only the owner of the show can invite', async () => {
      const other = await newUser('CREATOR');
      expect((await suite(other, 'invite', { userIds: [g[0]] })).status).toBe(403);
      expect((await suite(g[1], 'invite', { userIds: [g[0]] })).status).toBe(403);
    });
  });

  describe('blocks', () => {
    it('stop an invite in both directions', async () => {
      await block(host, g[0]);
      await block(g[1], host);
      expect((await invite(g[0])).status).toBe(403);
      expect((await invite(g[1])).status).toBe(403);
    });

    it('made between the invite and the answer stop the answer', async () => {
      await invite(g[0]);
      await block(g[0], host);
      expect((await accept(g[0])).status).toBe(403);
    });

    it.each([['host blocks guest', 0], ['guest blocks host', 1]])('%s: off camera at once', async (_, way) => {
      await bringOn(g[0]);
      await bringOn(g[1]);
      const [a, b] = way ? [g[0], host] : [host, g[0]];
      expect((await post(a, '/moderation/block', { userId: b })).body).toEqual({ blocked: true });
      expect(lk.removed).toEqual([g[0]]);
      expect(await state(g[0])).toBe('REMOVED');
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      expect(await state(g[1])).toBe('ACCEPTED');
    });

    it('leave blocked members out of the list to choose from', async () => {
      const tier = await prisma.creatorTier.create({ data: { creatorId, name: 'VIP', priceCents: 500 } as any });
      for (const id of [g[0], g[1]]) await prisma.fanSubscription.create({ data: { userId: id, creatorId, tierId: tier.id, status: 'ACTIVE', provider: 'STRIPE' } as any });
      await block(host, g[0]);
      expect((await suite(host, 'open')).body.candidates).toEqual({ eligible: 1, total: 2 });
    });
  });

  describe('going off camera', () => {
    it('a guest who leaves frees the place; the show and the others stay', async () => {
      await bringOn(g[0]);
      await bringOn(g[1]);
      await suite(g[0], 'leave');
      lk.room.delete(g[0]);
      await sweepGuests();
      expect([...lk.room].sort()).toEqual([host, g[1]].sort());
      expect(lk.deleted).toEqual([]);
      expect(lk.stopped).toEqual([]);
      expect((await prisma.stream.findUniqueOrThrow({ where: { id: show } })).status).toBe('LIVE');
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      expect((await bringOn(g[0])).status).toBe(200); // asked again
    });

    it('a removed guest is disconnected and cannot come back on the old pass', async () => {
      await bringOn(g[0]);
      expect((await suite(host, 'remove-guest', { userId: g[0] })).status).toBe(200);
      expect(lk.removed).toEqual([g[0]]);
      expect((await suite(g[0], 'join-token')).status).toBe(403);
      lk.room.add(g[0]); // used a pass that had not run out
      await sweepGuests();
      expect([...lk.room]).toEqual([host]);
    });

    it('an owner of the platform can take someone off; another creator cannot', async () => {
      await bringOn(g[0]);
      expect((await suite(await newUser('CREATOR'), 'remove-guest', { userId: g[0] })).status).toBe(403);
      expect((await suite(await newUser('ADMIN'), 'remove-guest', { userId: g[0] })).status).toBe(200);
    });

    it('sending everyone off never closes the room or stops the show', async () => {
      await bringOn(g[0]);
      await invite(g[1]);
      expect((await suite(host, 'end')).status).toBe(200);
      expect(lk).toMatchObject({ removed: [g[0]], deleted: [], stopped: [] });
      expect([...lk.room]).toEqual([host]);
      expect([await state(g[0]), await state(g[1])]).toEqual(['EXPIRED', 'EXPIRED']);
      expect((await accept(g[1])).status).toBe(400);
      lk.room.add(g[0]); // back on a pass that had not run out
      await sweepGuests();
      expect([...lk.room]).toEqual([host]);
      // And it opens again in the same show.
      expect((await suite(host, 'open')).status).toBe(201);
      expect((await bringOn(g[1])).status).toBe(200);
    });

    it('ending the show closes the guests too', async () => {
      await bringOn(g[0]);
      await post(host, `/streams/${show}/end`);
      expect(lk.deleted).toEqual([show]);
      expect((await session()).status).toBe('ENDED');
      expect((await suite(g[0], 'join-token')).status).toBe(409);
      expect((await suite(host, 'open')).status).toBe(409);
    });
  });

  describe('the sweep', () => {
    const later = (s: number) => sweepGuests(Date.now() + s * 1000);

    it('gives up the place of someone gone a minute, not of a short drop', async () => {
      await bringOn(g[0]);
      lk.room.delete(g[0]);
      await later(0);
      await later(45);
      expect(await state(g[0])).toBe('ACCEPTED');
      lk.room.add(g[0]);
      await later(50);
      lk.room.delete(g[0]);
      await later(65);
      expect(await state(g[0])).toBe('ACCEPTED'); // the clock started over
      await later(130);
      expect(await state(g[0])).toBe('EXPIRED');
    });

    it('takes guests off when the host has been gone a minute, so the show can end', async () => {
      await bringOn(g[0]);
      lk.room.delete(host);
      await later(0);
      await later(30);
      expect(lk.room.has(g[0])).toBe(true);
      await later(61);
      expect([...lk.room]).toEqual([]);
      expect((await session()).status).toBe('ENDED');
      expect(lk.deleted).toEqual([]);
    });

    it('changes nothing while LiveKit cannot be reached, however long', async () => {
      await bringOn(g[0]);
      lk.down = true;
      await later(0);
      await later(600);
      lk.down = false;
      await later(601);
      expect([...lk.room].sort()).toEqual([host, g[0]].sort());
      expect(await state(g[0])).toBe('ACCEPTED');
      // Missing, then no answer for a while: the minute starts again.
      lk.room.delete(host);
      await later(610);
      lk.down = true;
      await later(700);
      lk.down = false;
      await later(710);
      expect(lk.room.has(g[0])).toBe(true);
    });

    it('removes strangers and deleted accounts, never the host', async () => {
      await bringOn(g[0]);
      lk.room.add(g[1]);
      await prisma.user.update({ where: { id: g[0] }, data: { deletedAt: new Date() } });
      await later(0);
      expect([...lk.room]).toEqual([host]);
      expect(await state(g[0])).toBe('REMOVED');
    });

    it('closes up when the show ended some other way', async () => {
      await bringOn(g[0]);
      await prisma.stream.update({ where: { id: show }, data: { status: 'ENDED' } });
      await later(0);
      expect((await session()).status).toBe('ENDED');
      expect(lk.room.has(g[0])).toBe(false);
    });
  });

  describe('opening', () => {
    it('waits for a show that is drawn by our page', async () => {
      lk.page = false;
      const r = await suite(host, 'open');
      expect(r.status).toBe(409);
      expect(r.body.error.message).toBe('Guests can join from your next show.');
      lk.down = true;
      expect((await suite(host, 'open')).status).toBe(503);
    });

    it('needs the show to be live', async () => {
      await prisma.stream.update({ where: { id: show }, data: { status: 'SCHEDULED' } });
      expect((await suite(host, 'open')).status).toBe(409);
      expect((await invite(g[0])).status).toBe(409);
    });
  });

  it('a show with no picture from our page starts again on the built-in grid, once', async () => {
    const egress = async () => (await prisma.stream.findUniqueOrThrow({ where: { id: show } })).livekitEgressId;
    lk.stuck = true;
    await fallBackToGrid(show, 'eg_live', 'key'); // already live
    expect(lk.started).toEqual([]);
    await prisma.stream.update({ where: { id: show }, data: { status: 'SCHEDULED' } });
    lk.stuck = false;
    await fallBackToGrid(show, 'eg_live', 'key'); // only slow
    expect(lk.started).toEqual([]);
    lk.stuck = true;
    await fallBackToGrid(show, 'eg_live', 'key');
    await fallBackToGrid(show, 'eg_live', 'key');
    expect(lk.started).toEqual([null]);
    expect(lk.stopped).toEqual(['eg_live']);
    expect(await egress()).toBe('eg_1');
  });
});
