import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('hearts on shows and recordings (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { replayRouter, streamReplayRouter } = await import('../../server/src/routes/replays');
  const { reelRouter } = await import('../../server/src/routes/reels');
  const { errorHandler } = await import('../../server/src/middleware/error');

  let server: any;
  let n = 0;
  let host: string;
  let fan: string;
  let creatorId: string;
  let streamId: string;
  const newUser = async () => {
    const id = `sl_${Date.now()}_${++n}`;
    await prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
    return id;
  };
  const call = async (method: string, path: string, as?: string) => {
    const auth = as ? { authorization: `Bearer ${jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET, { algorithm: 'HS256' })}` } : {};
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: auth as any });
    return { status: res.status, body: (await res.json()) as any };
  };
  const like = (as?: string) => call('POST', `/streams/${streamId}/like`, as);
  const card = async (as?: string) => (await call('GET', '/replays/recent', as)).body.replays.find((r: any) => r.id === streamId);
  const change = (data: any) => prisma.stream.update({ where: { id: streamId }, data });

  beforeAll(async () => {
    const app = express();
    app.use('/replays', replayRouter);
    app.use('/streams', streamReplayRouter);
    app.use('/reels', reelRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    host = await newUser();
    fan = await newUser();
    creatorId = (await prisma.creatorProfile.create({ data: { userId: host } })).id;
    streamId = (await prisma.stream.create({ data: {
      creatorId, title: 't', status: 'ARCHIVED', replayUrl: 'https://stream.mux.com/abc.m3u8',
      startedAt: new Date(Date.now() - 600_000), endedAt: new Date(Date.now() - 300_000),
    } })).id;
  });

  it('one heart per person, and a second tap takes it back', async () => {
    expect((await like(fan)).body).toEqual({ liked: true, likes: 1 });
    expect((await like(host)).body).toEqual({ liked: true, likes: 2 });
    expect(await card(fan)).toMatchObject({ likes: 2, liked: true, gifts: 0, creator: { userId: host } });
    expect(await card()).toMatchObject({ likes: 2, liked: false });
    expect((await like(fan)).body).toEqual({ liked: false, likes: 1 });
    expect((await call('GET', `/streams/${streamId}/replay`, fan)).body.stream).toMatchObject({ likes: 1, liked: false });
  });

  it('many taps at once never leave two hearts or an error', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => like(fan)));
    expect(all.every((r) => r.status === 200)).toBe(true);
    expect(await prisma.streamLike.count({ where: { streamId } })).toBeLessThanOrEqual(1);
  });

  it('the Reels page and the feed both say a clip is already liked', async () => {
    const reel = await prisma.reel.create({ data: { creatorId, videoUrl: 'x', hashtags: [] } });
    await call('POST', `/reels/${reel.id}/like`, fan);
    for (const path of ['/reels/suggested?limit=100', '/reels?limit=100']) {
      const at = async (as?: string) => (await call('GET', path, as)).body.reels.find((r: any) => r.id === reel.id);
      expect(await at(fan)).toMatchObject({ liked: true, likesCount: 1, giftCount: 0 });
      expect(await at()).toMatchObject({ liked: false });
    }
  });

  it('needs an account', async () => { expect((await like()).status).toBe(401); });

  it('refuses whoever may not watch: blocked, hidden, removed, members only, not over', async () => {
    const block = await prisma.userBlock.create({ data: { blockerId: host, blockedId: fan } });
    expect((await like(fan)).status).toBe(404);
    await prisma.userBlock.delete({ where: { id: block.id } });

    await prisma.user.update({ where: { id: host }, data: { hiddenFromPublic: true } });
    expect((await like(fan)).status).toBe(404);
    await prisma.user.update({ where: { id: host }, data: { hiddenFromPublic: false } });

    await change({ streamType: 'PREMIUM' });
    expect((await like(fan)).status).toBe(403);
    expect((await like(host)).status).toBe(200);
    await change({ streamType: 'PUBLIC', endedAt: new Date(Date.now() - 20 * 86_400_000) });
    expect((await like(fan)).body.error.code ?? (await like(fan)).body.code).toBe('PLUS_REQUIRED');

    await change({ status: 'SCHEDULED' });
    expect((await like(fan)).status).toBe(404);
    expect(await prisma.streamLike.count({ where: { streamId, userId: fan } })).toBe(0);
  });

  it('a heart given while live stays on the recording', async () => {
    await change({ status: 'LIVE', replayUrl: null, endedAt: null });
    expect((await like(fan)).body.likes).toBe(1);
    await change({ status: 'ARCHIVED', replayUrl: 'https://stream.mux.com/abc.m3u8', endedAt: new Date() });
    expect((await card()).likes).toBe(1);
  });

  it('the count stays when the person who liked it is removed, as on clips', async () => {
    await like(fan);
    await prisma.user.delete({ where: { id: fan } });
    expect((await card()).likes).toBe(1);
  });

  it('clips say whether you already liked them', async () => {
    const reel = await prisma.reel.create({ data: { creatorId, videoUrl: 'https://x.test/a.mp4', hashtags: [] } });
    await call('POST', `/reels/${reel.id}/like`, fan);
    const find = async (as?: string) => (await call('GET', '/reels?limit=5', as)).body.reels.find((r: any) => r.id === reel.id);
    expect(await find(fan)).toMatchObject({ liked: true, likesCount: 1, giftCount: 0 });
    expect(await find()).toMatchObject({ liked: false, likesCount: 1 });
  });
});
