import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Needs a real Postgres: the guarantee is a unique key under concurrency.
// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('one press of Send is one charge (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { threadRouter } = await import('../../server/src/routes/threads');
  const { errorHandler } = await import('../../server/src/middleware/error');

  let server: any;
  let n = 0;
  let fan: string;
  let creatorId: string;
  let streamId: string;
  const newUser = (threadBalance = 0) => {
    const id = `go_${Date.now()}_${++n}`;
    return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', threadBalance } });
  };
  const send = async (body: object, as = fan) => {
    const token = jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET, { algorithm: 'HS256' });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/gift`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ streamId, giftType: 'crown', ...body }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const state = async () => ({
    fan: (await prisma.user.findUniqueOrThrow({ where: { id: fan } })).threadBalance,
    creator: (await prisma.creatorProfile.findUniqueOrThrow({ where: { id: creatorId } })).threadBalance,
    gifts: await prisma.gift.count({ where: { creatorId } }),
    chat: await prisma.chatMessage.count({ where: { streamId } }),
  });

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(threadRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    fan = (await newUser(1200)).id;
    creatorId = (await prisma.creatorProfile.create({ data: { userId: (await newUser()).id } })).id;
    streamId = (await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } })).id;
  });

  it('charges once when six copies arrive together', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => send({ attemptId: 'attempt-1' })));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(new Set(all.map((r) => r.body.gift.id)).size).toBe(1);
    expect(all.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect(await state()).toEqual({ fan: 700, creator: 500, gifts: 1, chat: 1 });
  });

  it('gives the first answer after the coins ran out and the live ended', async () => {
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 500 } });
    const first = await send({ attemptId: 'attempt-1' });
    await prisma.stream.update({ where: { id: streamId }, data: { status: 'ENDED' } });
    const again = await send({ attemptId: 'attempt-1' });
    expect(again).toMatchObject({ status: 200, body: { duplicate: true, balance: 0, gift: { id: first.body.gift.id } } });
    expect((await state()).creator).toBe(500);
  });

  it('charges each new press, and each send without an id', async () => {
    await send({ attemptId: 'attempt-1' });
    await send({ attemptId: 'attempt-2' });
    await send({ giftType: 'heart' });
    await send({ giftType: 'heart' });
    expect(await state()).toMatchObject({ gifts: 4, fan: 198 });
  });

  it('refuses one id for a different gift, and keeps ids separate per person', async () => {
    await send({ attemptId: 'attempt-1' });
    expect((await send({ attemptId: 'attempt-1', giftType: 'heart' })).status).toBe(409);
    const other = (await newUser(500)).id;
    expect((await send({ attemptId: 'attempt-1' }, other)).body.duplicate).toBeUndefined();
    expect((await state()).gifts).toBe(2);
  });

  it('lets a refused send go through later with the same id', async () => {
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 10 } });
    expect((await send({ attemptId: 'attempt-1' })).status).toBe(402);
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 500 } });
    expect((await send({ attemptId: 'attempt-1' })).body).toMatchObject({ success: true, balance: 0 });
  });
});
