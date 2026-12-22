import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('the viewer count is people watching (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { engagementRouter } = await import('../../server/src/routes/engagement');
  const { sweepViewerCounts } = await import('../../server/src/services/presence');
  const { errorHandler } = await import('../../server/src/middleware/error');

  let server: any;
  let n = 0;
  let host: string;
  let fan: string;
  let streamId: string;
  const newUser = async () => {
    const id = `vc_${Date.now()}_${++n}`;
    await prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
    return id;
  };
  const call = async (method: string, path: string, as?: string | null, body?: object) => {
    const auth = as ? { authorization: `Bearer ${jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET, { algorithm: 'HS256' })}` } : {};
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${streamId}/${path}`, {
      method, headers: { 'content-type': 'application/json', ...auth } as any, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const join = async (as?: string) => (await call('POST', 'join', as)).body.sessionId as string;
  const count = async () => (await call('GET', 'viewer-count')).body.count;
  const stored = () => prisma.stream.findUniqueOrThrow({ where: { id: streamId }, select: { viewerCount: true, peakViewers: true } });
  const goQuiet = (id: string) => prisma.viewerSession.update({ where: { id }, data: { lastSeenAt: new Date(Date.now() - 60_000) } });

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(engagementRouter);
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
    const creator = await prisma.creatorProfile.create({ data: { userId: host } });
    streamId = (await prisma.stream.create({ data: { creatorId: creator.id, title: 't', status: 'LIVE' } })).id;
  });

  it('never counts the host, however often they rejoin', async () => {
    for (let i = 0; i < 4; i++) await join(host);
    expect(await count()).toBe(0);
    expect(await stored()).toEqual({ viewerCount: 0, peakViewers: 0 });
  });

  it('counts one person once on two screens, and each guest', async () => {
    await join(fan);
    await join(fan);
    await join();
    expect(await stored()).toEqual({ viewerCount: 2, peakViewers: 2 });
  });

  it('keeps members and guests who are still there, and brings back a phone that slept', async () => {
    const [mine, guest] = [await join(fan), await join()];
    await goQuiet(mine);
    await goQuiet(guest);
    await sweepViewerCounts();
    expect((await stored()).viewerCount).toBe(0);
    expect((await call('POST', 'ping', fan, { sessionId: mine })).status).toBe(200);
    expect((await call('POST', 'ping', null, { sessionId: guest })).status).toBe(200);
    expect(await stored()).toEqual({ viewerCount: 2, peakViewers: 2 });
  });

  it('leaving takes one person off once, never below zero, and nobody can end another session', async () => {
    const mine = await join(fan);
    expect((await call('POST', 'leave', host, { sessionId: mine })).status).toBe(403);
    expect(await count()).toBe(1);
    for (let i = 0; i < 3; i++) expect((await call('POST', 'leave', fan, { sessionId: mine })).status).toBe(200);
    await call('POST', 'ping', fan, { sessionId: mine });
    expect(await stored()).toEqual({ viewerCount: 0, peakViewers: 1 });
  });
});
