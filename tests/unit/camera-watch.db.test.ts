import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Needs a real Postgres: the count and who may end the show live in the row.
// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, { LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long', LIVEKIT_WS_URL: 'wss://livekit.test' });

// LiveKit is a stand-in at its own client, so our reading of its answers is tested too.
const lk = vi.hoisted(() => ({
  people: [] as any[], down: false, noRoom: false, sending: true, asked: 0, started: 0, deleted: 0, rooms: [] as any[], rung: [] as string[],
}));
vi.mock('../../server/node_modules/livekit-server-sdk', async (real) => {
  const sdk = await real<any>();
  return {
    ...sdk,
    RoomServiceClient: class {
      async listParticipants() {
        lk.asked++;
        if (lk.down) throw new Error('unreachable');
        if (lk.noRoom) throw new sdk.TwirpError('Not Found', 'no room', 404, 'not_found');
        return lk.people;
      }
      async createRoom(o: any) { lk.rooms.push(o); }
      async deleteRoom() { lk.deleted++; }
    },
    EgressClient: class {
      async listEgress() { if (lk.down) throw new Error('unreachable'); return lk.sending ? [{}] : []; }
      async startRoomCompositeEgress() { lk.sending = true; return { egressId: `eg_new_${++lk.started}` }; }
      async stopEgress() {}
    },
  };
});
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/email', async (real) => ({ ...(await real<object>()), sendModerationAlert: async () => {} }));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({ ...(await real<object>()), isMuxConfigured: () => false }));
vi.mock('../../server/src/services/pushNotifications', async (real) => ({ ...(await real<object>()), ringUser: async (id: string) => { lk.rung.push(id); return true; } }));

describe.skipIf(!isLocal)('a host whose camera stops (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { streamRouter } = await import('../../server/src/routes/streams');
  const { livekitRouter } = await import('../../server/src/routes/livekit');
  const { muxWebhookRouter } = await import('../../server/src/routes/muxWebhook');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const watch = await import('../../server/src/services/cameraWatch');
  const { sweepCameras, checkCamera, pictureStoppedAtMux } = watch;

  let server: any;
  let n = 0;
  let host: string;
  let show: string;
  let creatorId: string;
  const T0 = Date.now();
  let time = T0;
  const clock = { now: () => time, wait: async (ms: number) => { time += ms; } };
  const VIDEO = 1, AUDIO = 0, ACTIVE = 2;
  const person = (identity: string, camera: 'on' | 'muted' | 'none' = 'on', joined = T0 - 600_000) => ({
    identity, state: ACTIVE, joinedAt: BigInt(Math.floor(joined / 1000)), joinedAtMs: BigInt(joined),
    tracks: [{ type: AUDIO, muted: false }, ...(camera === 'none' ? [] : [{ type: VIDEO, muted: camera === 'muted' }])],
  });
  const row = () => prisma.stream.findUniqueOrThrow({ where: { id: show } });
  const status = async () => (await row()).status;
  /** Look every 10 seconds, as the server does. */
  const run = async (seconds: number) => {
    const until = time + seconds * 1000;
    while (time < until) { time += 10_000; await sweepCameras(clock); }
  };
  const call = async (method: string, path: string, body?: object, as = host) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt.sign({ userId: as, role: 'CREATOR' }, env.JWT_SECRET)}` },
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  beforeAll(async () => {
    const app = express();
    app.use('/mux', muxWebhookRouter);
    app.use(express.json());
    app.use('/streams', streamRouter);
    app.use('/livekit', livekitRouter);
    app.use(errorHandler);
    server = app.listen(0);
  });
  beforeEach(async () => {
    await prisma.stream.updateMany({ where: { status: 'LIVE' }, data: { status: 'ENDED' } }); // this file's own earlier shows
    time = T0;
    host = `cw_${T0}_${++n}`;
    await prisma.user.create({ data: { id: host, role: 'CREATOR', email: `${host}@test.local`, username: host, displayName: 'Ava', passwordHash: 'x' } });
    await prisma.ageCheck.create({ data: { userId: host, birthDate: new Date('1990-05-01') } });
    creatorId = (await prisma.creatorProfile.create({ data: { userId: host, isLive: true } })).id;
    show = (await prisma.stream.create({
      data: { creatorId, title: 'A show', status: 'LIVE', startedAt: new Date(T0 - 600_000), muxStreamId: `mux_${host}`, muxStreamKey: 'key', livekitEgressId: 'eg_1', livekitRoomName: `room_${host}`, cameraOff: false },
    })).id;
    Object.assign(lk, { people: [person(host)], down: false, noRoom: false, sending: true, asked: 0, started: 0, deleted: 0, rooms: [], rung: [] });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { startsWith: `cw_${T0}_` } } });
    server?.close();
    await prisma.$disconnect();
  });

  it('leaves a show with a picture alone', async () => {
    await run(300);
    expect(await row()).toMatchObject({ status: 'LIVE', cameraGoneAt: null });
  });

  it('ends it after 2 minutes without one, once, the ordinary way', async () => {
    lk.people = [];
    await run(110);
    expect(await status()).toBe('LIVE');
    await run(30);
    expect(await row()).toMatchObject({ status: 'ENDED', endedAt: expect.any(Date) });
    expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: creatorId } })).isLive).toBe(false);
    await run(120);
    expect(lk.deleted).toBe(1);
  });

  it('a camera the phone took away counts, and so does a room that has closed', async () => {
    lk.people = [person(host, 'muted')];
    await run(140);
    expect(await status()).toBe('ENDED');
  });
  it('a closed room is an answer, not a failure', async () => {
    lk.noRoom = true;
    await run(140);
    expect(await status()).toBe('ENDED');
  });

  it('back just before the limit carries on, and the next drop starts from nothing', async () => {
    lk.people = [];
    await run(115);
    lk.people = [person(host, 'on', time)];
    await run(10);
    expect(await row()).toMatchObject({ status: 'LIVE', cameraGoneAt: null, cameraToldAt: null, livekitEgressId: 'eg_1' });
    lk.people = [];
    await run(110);
    expect(await status()).toBe('LIVE');
  });
  it('back in the room at the limit with the camera still starting gets a moment, not for ever', async () => {
    lk.people = [];
    await run(115);
    lk.people = [person(host, 'none', time)];
    await run(10);
    expect(await status()).toBe('LIVE');
    await run(40);
    expect(await status()).toBe('ENDED');
  });

  it('changing camera is not a drop', async () => {
    lk.people = [person(host, 'none')];
    await sweepCameras({ now: clock.now, wait: async () => { lk.people = [person(host)]; } });
    expect((await row()).cameraGoneAt).toBeNull();
  });

  it('LiveKit unreachable never ends a show, however long', async () => {
    lk.people = [];
    await run(60);
    lk.down = true;
    await run(600);
    expect(await status()).toBe('LIVE');
    // Reachable again: nobody watched meanwhile, so the 2 minutes start again.
    lk.down = false;
    await run(100);
    expect(await status()).toBe('LIVE');
    await run(40);
    expect(await status()).toBe('ENDED');
  });

  it('a quick restart keeps the count', async () => {
    lk.people = [];
    await run(70);
    vi.resetModules(); // nothing in memory survives
    const again = await import('../../server/src/services/cameraWatch');
    time += 30_000;
    await again.sweepCameras(clock);
    time += 30_000;
    await again.sweepCameras(clock);
    expect(await status()).toBe('ENDED');
  });
  it('a long time down does not end a show at the first look', async () => {
    lk.people = [];
    await run(30);
    time += 10 * 60_000;
    await sweepCameras(clock);
    expect(await status()).toBe('LIVE');
    await run(130);
    expect(await status()).toBe('ENDED');
  });

  it('streaming software is left to Mux: LiveKit is not even asked', async () => {
    await prisma.stream.update({ where: { id: show }, data: { livekitEgressId: null } });
    lk.people = [];
    await run(300);
    expect(await status()).toBe('LIVE');
    expect(lk.asked).toBe(0);
    expect(await pictureStoppedAtMux(`mux_${host}`)).toBe(false);
  });

  it('a camera turned off on purpose never ends the show, until the host is gone', async () => {
    expect((await call('POST', `/streams/${show}/camera`, { state: 'off' })).status).toBe(200);
    lk.people = [person(host, 'muted')];
    await run(600);
    expect(await row()).toMatchObject({ status: 'LIVE', cameraGoneAt: null });
    expect(lk.rung).toEqual([]);
    lk.people = [];
    await run(140);
    expect(await status()).toBe('ENDED');
  });
  it('an app too old to say so is not ended for it either', async () => {
    await prisma.stream.update({ where: { id: show }, data: { cameraOff: null } });
    lk.people = [person(host, 'muted')];
    await run(600);
    expect(await status()).toBe('LIVE');
  });

  it('a guest leaving is nothing; a guest still on does not stand in for the host', async () => {
    lk.people = [person(host), person('a-guest', 'none')];
    await run(300);
    expect((await row()).cameraGoneAt).toBeNull();
    lk.people = [person('a-guest')];
    await run(140);
    expect(await status()).toBe('ENDED');
  });

  it('two servers, and two looks at once, end it once and ring once', async () => {
    vi.resetModules();
    const other = await import('../../server/src/services/cameraWatch');
    lk.people = [];
    await run(10);
    for (let i = 0; i < 14; i++) {
      time += 10_000;
      await Promise.all([sweepCameras(clock), other.sweepCameras(clock), checkCamera(show, clock), other.checkCamera(show, clock)]);
    }
    expect(await status()).toBe('ENDED');
    expect(lk.deleted).toBe(1);
    expect(lk.rung).toEqual([host]);
  });

  it('rings once per drop, and not a host whose screen has told them', async () => {
    lk.people = [];
    await run(60);
    expect(lk.rung).toHaveLength(1);
    lk.people = [person(host)];
    await run(10);
    lk.people = [];
    await run(40);
    expect(lk.rung).toHaveLength(2);
    lk.people = [person(host)];
    await run(10);
    lk.people = [person(host, 'muted')];
    await call('POST', `/streams/${show}/camera`, { state: 'dropped' });
    await run(60);
    expect(lk.rung).toHaveLength(2);
  });

  it('a recorder that died while the host was away is started again, once', async () => {
    lk.people = [];
    await run(60);
    lk.sending = false;
    lk.people = [person(host)];
    vi.resetModules();
    const other = await import('../../server/src/services/cameraWatch');
    time += 10_000;
    await Promise.all([sweepCameras(clock), other.sweepCameras(clock)]);
    await run(20);
    expect(lk.started).toBe(1);
    expect(await row()).toMatchObject({ status: 'LIVE', cameraGoneAt: null, livekitEgressId: 'eg_new_1' });
  });

  it('Mux going quiet is not the end of a camera show', async () => {
    lk.sending = false;
    expect(await pictureStoppedAtMux(`mux_${host}`)).toBe(true);
    await vi.waitFor(async () => expect(await row()).toMatchObject({ status: 'LIVE', cameraGoneAt: null, livekitEgressId: 'eg_new_1' }));
  });

  it('a restarted recorder sends no second live alert, and the show keeps its start time', async () => {
    const fan = `cw_${T0}_${++n}`;
    await prisma.user.create({ data: { id: fan, email: `${fan}@test.local`, username: fan, displayName: 'Bo', passwordHash: 'x' } });
    await prisma.userFollow.create({ data: { followerId: fan, creatorId } });
    const active = async () => {
      const body = JSON.stringify({ id: `ev_${T0}_${++n}`, type: 'video.live_stream.active', data: { id: `mux_${host}` } });
      const t = Math.floor(Date.now() / 1000);
      const sig = createHmac('sha256', env.MUX_WEBHOOK_SECRET!).update(`${t}.${body}`).digest('hex');
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mux`, {
        method: 'POST', body, headers: { 'content-type': 'application/json', 'mux-signature': `t=${t},v1=${sig}` },
      });
      expect(res.status).toBe(200);
    };
    const told = () => prisma.notificationDelivery.count({ where: { userId: fan } });
    await active(); // alerts go out after the answer
    await vi.waitFor(async () => expect(await told()).toBe(1), 5000);
    const { startedAt } = await row();
    lk.sending = false;
    await pictureStoppedAtMux(`mux_${host}`);
    await vi.waitFor(async () => expect(await row()).toMatchObject({ cameraGoneAt: null }));
    await active();
    await new Promise((r) => setTimeout(r, 1500));
    expect(await told()).toBe(1);
    expect((await row()).startedAt).toEqual(startedAt);
  });

  it('screens are told in lengths of time, never the private columns', async () => {
    await prisma.stream.update({ where: { id: show }, data: { cameraGoneAt: new Date(Date.now() - 30_000), cameraCheckedAt: new Date() } });
    const seen = (await call('GET', `/streams/${show}`)).body.stream;
    expect(seen.camera.goneForMs).toBeGreaterThanOrEqual(30_000);
    expect(seen).not.toHaveProperty('cameraOff');
    expect(seen).not.toHaveProperty('cameraGoneAt');
    const { camera } = (await call('GET', `/streams/${show}/status`)).body;
    expect(camera.endsInMs).toBeGreaterThan(80_000);
    expect(camera.endsInMs).toBeLessThanOrEqual(90_000);
  });

  it('only the host may speak for the camera, and finds their own show again', async () => {
    expect((await call('POST', `/streams/${show}/camera`, { state: 'off' }, 'someone-else')).status).toBe(403);
    expect((await call('POST', `/streams/${show}/camera`, { state: 'maybe' })).status).toBe(400);
    expect((await call('GET', '/streams/mine/on-air')).body.stream.id).toBe(show);
    expect((await call('GET', '/streams/mine/on-air', undefined, 'someone-else')).body.stream).toBeNull();
    expect((await call('POST', '/livekit/token', { streamId: show })).status).toBe(200);
    expect(lk.rooms[0]).toMatchObject({ name: `room_${host}`, departureTimeout: 180 });
    await prisma.stream.update({ where: { id: show }, data: { status: 'ENDED' } });
    expect((await call('POST', '/livekit/token', { streamId: show })).status).toBe(409);
  });
});
