import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Under 18: recordings are for the person and owners only, everywhere, and come
// back by themselves. Real routes on a migrated throwaway LOCAL Postgres only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/ownerAlerts', () => ({ alertOwners: async () => {} }));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({
  ...(await real<object>()), isMuxConfigured: () => false, isSigningConfigured: () => false,
}));

describe.skipIf(!isLocal)('under 18: recordings (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { closedAccountsChanged } = await import('../../server/src/services/closedAccounts');
  const { todayIn } = await import('../../server/src/utils/age');
  const { correctBirthDate, giveBirthDate } = await import('../../server/src/services/birthDate');
  const { streamReplayRouter } = await import('../../server/src/routes/replays');
  // Same order as server/src/index.ts.
  const routes = [...await Promise.all([
    ['streams', 'streamRouter', '/streams'], ['replays', 'replayRouter', '/replays'], ['users', 'userRouter', '/users'],
    ['creators', 'creatorRouter', '/creators'], ['search', 'searchRouter', '/search'], ['recommendations', 'recommendationRouter', '/recommendations'],
    ['feed', 'feedRouter', '/feed'], ['personalizedFeed', 'personalizedFeedRouter', '/feed'], ['reels', 'reelRouter', '/reels'],
  ].map(async ([file, name, at]) => [at, ((await import(`../../server/src/routes/${file}.ts`)) as any)[name]] as const)),
  ['/streams', streamReplayRouter] as const];

  let server: any;
  let n = 0;
  const roles = new Map<string, string>();
  const newUser = async (role: 'VIEWER' | 'CREATOR' | 'MODERATOR' | 'ADMIN' = 'VIEWER') => {
    const id = `ur_${Date.now()}_${++n}`;
    roles.set(id, role);
    await prisma.user.create({ data: { id, role, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', avatarUrl: 'https://x.test/a.jpg' } });
    return id;
  };
  const call = async (path: string, as?: string, method = 'GET') => {
    const headers: any = as ? { authorization: `Bearer ${jwt.sign({ userId: as, role: roles.get(as) }, env.JWT_SECRET, { algorithm: 'HS256' })}` } : {};
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any, cache: res.headers.get('cache-control') };
  };

  const thisYear = todayIn('UTC').year;
  const TEEN = { year: thisYear - 15, month: 5, day: 1 };
  const ADULT = { year: 1990, month: 5, day: 1 };
  const DAY = 86_400_000;
  let host: string; let fan: string; let member: string; let owner: string; let creatorId: string;
  let open: string; let old: string; let members: string; let bare: string;
  let marks: string[]; // the playback ids: in no answer to anybody else
  const newShow = async (creator: string, tag: string, data: object = {}) => (await prisma.stream.create({ data: {
    creatorId: creator, title: 'A show', status: 'ARCHIVED', muxPlaybackId: `live${tag}`, replayUrl: `https://stream.mux.com/rec${tag}.m3u8`,
    thumbnailUrl: `https://image.mux.com/rec${tag}/thumbnail.jpg`, peakViewers: 1_000_000 + n,
    startedAt: new Date(Date.now() - 600_000), endedAt: new Date(Date.now() - 1000), ...data,
  } })).id;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    for (const [at, router] of routes) app.use(at, router);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.stream.deleteMany({ where: { creator: { userId: { in: [...roles.keys()] } } } }); // out of the way of other tests' lists
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    [host, fan, member, owner] = [await newUser('CREATOR'), await newUser(), await newUser(), await newUser('ADMIN')];
    creatorId = (await prisma.creatorProfile.create({ data: { userId: host } })).id;
    await prisma.userFollow.createMany({ data: [fan, member, host].map((followerId) => ({ followerId, creatorId })) });
    const tier = await prisma.creatorTier.create({ data: { creatorId, name: 'VIP', priceCents: 500 } });
    await prisma.fanSubscription.create({ data: { userId: member, creatorId, tierId: tier.id, status: 'ACTIVE', provider: 'STRIPE' } });
    const tag = `x${Date.now()}x${n}`;
    open = await newShow(creatorId, `${tag}open`);
    old = await newShow(creatorId, `${tag}old`, { endedAt: new Date(Date.now() - 40 * DAY) });
    members = await newShow(creatorId, `${tag}mem`, { streamType: 'PREMIUM' });
    bare = await newShow(creatorId, `${tag}bare`, { status: 'ENDED', replayUrl: null, thumbnailUrl: null });
    marks = [`rec${tag}`, `live${tag}`];
  });

  const LISTS = (name: string) => [
    '/replays/recent', '/streams?status=ENDED&limit=100', '/streams?status=ARCHIVED&limit=100', '/streams?status[in][]=ARCHIVED&limit=100',
    `/users/profile/${name}`, '/search?q=', `/search?q=${name}`, '/search/explore', '/feed', '/feed/personalized', '/creators/recent', '/reels?limit=50',
  ];
  const SIGNED_IN = ['/replays?following=1&limit=60', '/recommendations/streams?limit=50'];
  const missing = async (as?: string) => (await call('/streams/no-such-show/replay', as));

  it('nobody else finds or opens one: signed out, a follower, a member, a moderator', async () => {
    const mod = await newUser('MODERATOR');
    await prisma.userFollow.create({ data: { followerId: mod, creatorId } });
    // First that the lists do carry them, so an empty answer below means something.
    expect((await call('/replays/recent', fan)).text).toContain(open);
    expect((await call('/replays?following=1', fan)).text).toContain(open);
    expect((await call('/streams?status=ARCHIVED&limit=100', member)).text).toContain(members);
    expect((await call('/recommendations/streams?limit=50', fan)).text).toContain(open);
    expect((await call(`/users/profile/${host}`)).body.pastLives.map((l: any) => l.id)).toEqual([open, old]);
    expect((await call(`/streams/${members}/replay`, member)).status).toBe(200);

    await giveBirthDate(host, TEEN, 'UTC', true, true); // no waiting: the very next read is right
    for (const as of [undefined, fan, member, mod]) {
      for (const path of [...LISTS(host), ...(as ? SIGNED_IN : [])]) {
        const r = await call(path, as);
        expect(r.status, path).toBe(path.startsWith('/users/profile/') ? 404 : 200);
        for (const mark of [open, old, members, bare, ...marks]) expect(r.text, `${path} as ${as}`).not.toContain(mark);
      }
      for (const id of [open, old, members]) {
        const r = await call(`/streams/${id}/replay`, as);
        const gone = await missing(as);
        expect([r.status, r.text]).toEqual([gone.status, gone.text]); // not "members only", not "Plus"
        if (as) expect((await call(`/streams/${id}/like`, as, 'POST')).text).toBe((await call('/streams/no-such-show/like', as, 'POST')).text);
        expect((await call(`/streams/${id}`, as)).text).toBe((await call('/streams/no-such-show', as)).text);
      }
    }
    expect(await prisma.streamLike.count({ where: { streamId: { in: [open, old, members] } } })).toBe(0);
    expect(await prisma.replayView.count({ where: { streamId: open } })).toBe(0);
    // Someone held back but not closed, an owner: a member is not told their membership is gone, which the room reads from a missing field.
    await prisma.user.update({ where: { id: host }, data: { role: 'ADMIN' } });
    closedAccountsChanged();
    for (const as of [undefined, fan, member, mod]) for (const id of [open, old, members]) {
      const page = await call(`/streams/${id}`, as);
      expect(page.status).toBe(200);
      for (const mark of marks) expect(page.text).not.toContain(mark);
      expect(page.body).toMatchObject({ playbackUrl: null, tokens: null });
      expect(page.text).not.toMatch(/under.?18|birth/i);
    }
    expect((await call(`/streams/${members}`, member)).body.stream).toHaveProperty('muxPlaybackId', null);
  });

  it('owners still see everything, by link and on the page; nobody else does, not even them while the account is closed', async () => {
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    for (const id of [open, old, members]) {
      expect((await call(`/streams/${id}/replay`, owner)).body.replayUrl).toContain(marks[0]);
      expect((await call(`/streams/${id}`, owner)).body.stream.replayUrl).toContain(marks[0]);
      expect((await call(`/streams/${id}/replay`, host)).status).toBe(404);
      expect((await call(`/streams/${id}`, host)).status).toBe(404);
    }
    const page = (await call(`/users/profile/${host}`, owner)).body;
    expect(page.pastLives.map((l: any) => l.id)).toEqual([open, old]);
    expect(page.user.closed).toBe(true);
    // Lists are for what everybody can open, so owners don't find it there either.
    for (const path of ['/replays/recent', '/streams?status=ARCHIVED&limit=100']) expect((await call(path, owner)).text).not.toContain(open);
    expect(await call(`/streams/${open}/like`, host, 'POST')).toMatchObject({ status: 403, body: { code: 'ACCOUNT_CLOSED' } });
  });

  it('changes nothing stored, and a corrected date or an eighteenth birthday brings them back', async () => {
    const rows = () => prisma.stream.findMany({ where: { creatorId }, orderBy: { id: 'asc' } });
    const before = await rows();
    const seen = async () => [
      (await call(`/streams/${open}/replay`)).status, (await call('/replays/recent')).text.includes(open),
      (await call(`/users/profile/${host}`)).body.pastLives?.length, !!(await call(`/streams/${open}`)).body.stream?.replayUrl,
    ];
    expect(await seen()).toEqual([200, true, 2, true]);
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    expect(await seen()).toEqual([404, false, undefined, false]);
    await correctBirthDate(host, ADULT, owner);
    expect(await seen()).toEqual([200, true, 2, true]);

    const today = todayIn('UTC');
    const eighteen = Date.UTC(today.year - 18, today.month - 1, today.day);
    const born = (ms: number) => prisma.ageCheck.update({ where: { userId: host }, data: { birthDate: new Date(ms), timeZone: 'UTC' } }).then(closedAccountsChanged);
    await born(eighteen + 2 * DAY);
    expect(await seen()).toEqual([404, false, undefined, false]);
    await born(eighteen);
    expect(await seen()).toEqual([200, true, 2, true]);
    expect(await rows()).toEqual(before);
  });

  it('nobody else is affected: not answered, adult, or a creator beside them in the list', async () => {
    const other = await newUser('CREATOR');
    const otherCreator = (await prisma.creatorProfile.create({ data: { userId: other } })).id;
    const theirs = await newShow(otherCreator, `o${n}`);
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    const check = async () => {
      const r = await call('/replays/recent', fan);
      expect(r.text).toContain(theirs);
      expect(r.text).not.toContain(open);
      expect((await call(`/streams/${theirs}/replay`)).status).toBe(200);
      expect((await call(`/streams/${theirs}`)).body.stream).toMatchObject({ replayUrl: expect.any(String), muxPlaybackId: expect.any(String), thumbnailUrl: expect.any(String) });
      expect((await call(`/users/profile/${other}`)).body.pastLives).toHaveLength(1);
    };
    await check();
    await giveBirthDate(other, ADULT, 'UTC', true);
    await check();
  });

  it('the account, clips and booked shows are not there while closed, and are as they were once it opens', async () => {
    const reel = await prisma.reel.create({ data: { creatorId, videoUrl: 'x', hashtags: [] } });
    const booked = await newShow(creatorId, `b${n}`, { status: 'SCHEDULED', replayUrl: null, startedAt: null, endedAt: null, scheduledFor: new Date(Date.now() + DAY) });
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    expect((await call(`/users/profile/${host}`, fan)).status).toBe(404);
    for (const path of ['/streams?status=SCHEDULED&limit=100', '/reels?limit=50']) expect((await call(path, fan)).text).not.toContain(creatorId);
    expect((await call(`/streams/${booked}`, fan)).status).toBe(404);
    await correctBirthDate(host, ADULT, owner);
    const page = await call(`/users/profile/${host}`, fan);
    expect(page.body).toMatchObject({ user: { id: host, reelCount: 1, followerCount: 3 }, reels: [{ id: reel.id }], nextShow: { id: booked } });
    expect((await call('/streams?status=SCHEDULED&limit=100', fan)).text).toContain(booked);
    expect((await call(`/streams/${booked}`, fan)).body.playbackUrl).toBeTruthy();
  });

  it('a show on air or booked that already has a recording stays listed without it', async () => {
    const lists = ['/streams?status=LIVE&limit=100', '/streams?status=SCHEDULED&limit=100', '/feed/personalized', '/search/explore'];
    const both = async (as?: string) => {
      let all = '';
      for (const [status, data] of [['LIVE', { endedAt: null }], ['SCHEDULED', { scheduledFor: new Date(Date.now() + DAY) }]] as const) {
        await prisma.stream.update({ where: { id: open }, data: { status, viewerCount: 2_000_000, ...data } });
        for (const path of [...lists, `/streams/${open}`]) all += (await call(path, as)).text;
      }
      return all;
    };
    expect(await both()).toContain(marks[0]);
    // An owner who answered before accounts closed: never closed, only the recordings are held back.
    await prisma.user.update({ where: { id: host }, data: { role: 'ADMIN' } });
    roles.set(host, 'ADMIN');
    await prisma.ageCheck.create({ data: { userId: host, timeZone: 'UTC', birthDate: new Date(Date.UTC(TEEN.year, 4, 1)) } });
    closedAccountsChanged();
    for (const as of [undefined, fan, member]) {
      const all = await both(as);
      expect(all).toContain(open);
      expect(all).not.toContain(marks[0]);
    }
    expect((await call(`/streams/${open}`)).text).not.toContain(marks[1]); // booked again: its live id could play the old show
    expect((await call('/streams?status=SCHEDULED&limit=100', host)).text).toContain(marks[0]);
    expect((await call('/streams?status=SCHEDULED&limit=100', owner)).text).toContain(marks[0]);
  });

  it('nothing says a recording is being held back', async () => {
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    for (const as of [undefined, fan, member]) {
      for (const id of [open, members]) {
        for (const path of ['', '/status', '/diagnostics']) expect((await call(`/streams/${id}${path}`, as)).text, path).not.toContain('ARCHIVED');
      }
    }
    expect((await call(`/streams/${open}`, owner)).body.stream.status).toBe('ARCHIVED');
  });

  it('hidden ones never make a page short, and pages follow on from each other', async () => {
    const other = await newUser('CREATOR');
    const otherCreator = (await prisma.creatorProfile.create({ data: { userId: other } })).id;
    await prisma.userFollow.create({ data: { followerId: fan, creatorId: otherCreator } });
    const show = (creator: string, i: number, viewerCount: number, ago: number) => ({
      creatorId: creator, title: 'A show', status: 'ARCHIVED' as const, replayUrl: `https://stream.mux.com/p${i}.m3u8`, viewerCount,
      startedAt: new Date(Date.now() - ago - 600_000), endedAt: new Date(Date.now() - ago),
    });
    // More hidden ones than are read at a time, all ahead of the ones to show.
    await prisma.stream.createMany({ data: Array.from({ length: 230 }, (_, i) => show(creatorId, i, 9_000_000, 0)) });
    await prisma.stream.createMany({ data: Array.from({ length: 5 }, (_, i) => show(otherCreator, i, 8_000_000, 500)) });
    await giveBirthDate(host, TEEN, 'UTC', true, true);
    const page = async (q: string) => (await call(`/streams?status=ARCHIVED&${q}`, fan)).body.streams.map((s: any) => s.id);
    const five = await page('limit=5');
    expect(await prisma.stream.count({ where: { id: { in: five }, creatorId: otherCreator } })).toBe(5);
    expect([...await page('limit=2'), ...await page('limit=2&offset=2'), ...await page('limit=1&offset=4')]).toEqual(five);
    expect(await page('limit=0')).toEqual([]);
    for (const path of ['/replays/recent', '/replays?following=1']) {
      expect((await call(path, fan)).body.replays.filter((r: any) => r.creator.creatorId === otherCreator).length, path).toBeGreaterThan(0);
    }
  });

  it('the cost is the same however many people under 18 there are', async () => {
    const birthDate = new Date(Date.UTC(TEEN.year, 4, 1));
    const crowd = Array.from({ length: 33_000 }, (_, i) => ({ userId: `ur_crowd_${i}`, birthDate, timeZone: 'UTC' }));
    try {
      for (let i = 0; i < crowd.length; i += 8000) await prisma.ageCheck.createMany({ data: crowd.slice(i, i + 8000) });
      await giveBirthDate(host, TEEN, 'UTC', true, true);
      // More than one question to the database can carry.
      for (const path of ['/replays/recent', '/replays', `/users/profile/${owner}`, '/streams?status=ARCHIVED', '/streams?status=LIVE']) {
        expect((await call(path, fan)).status, path).toBe(200);
      }
      for (const path of [`/users/profile/${host}`, `/streams/${open}`]) expect((await call(path, fan)).status, path).toBe(404);
    } finally {
      await prisma.ageCheck.deleteMany({ where: { userId: { startsWith: 'ur_crowd_' } } });
    }
  }, 60_000);

  it('no answer that can carry a recording may be kept by a browser or a proxy', async () => {
    for (const path of ['/replays/recent', '/replays', `/streams/${open}/replay`, `/streams/${open}`, '/streams?status=ARCHIVED', `/users/profile/${host}`, '/recommendations/streams']) {
      expect((await call(path, fan)).cache, path).toContain('no-store');
    }
  });
});
