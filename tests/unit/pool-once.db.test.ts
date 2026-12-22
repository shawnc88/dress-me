import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Needs a real Postgres: the guarantee is a unique key under concurrency.
// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('one press on a club gift is one charge (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { poolRouter } = await import('../../server/src/routes/pools');
  const { errorHandler } = await import('../../server/src/middleware/error');

  let server: any;
  let n = 0;
  let fan: string;
  let friend: string;
  let creatorId: string;
  let streamId: string;
  let poolId: string;
  const newUser = (threadBalance = 0) => {
    const id = `po_${Date.now()}_${++n}`;
    return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x', threadBalance } });
  };
  const newFan = async (threadBalance: number) => {
    const { id } = await newUser(threadBalance);
    await prisma.fanClubMember.create({ data: { creatorId, userId: id } });
    return id;
  };
  const post = async (path: string, body: object, as = fan) => {
    const token = jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET, { algorithm: 'HS256' });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const chip = (body: object, as = fan, pool = poolId) => post(`/${pool}/chip`, body, as);
  const open = (body: object = {}, as = fan) => post('/', { streamId, giftType: 'crown', ...body }, as);
  const copies = <T>(f: () => Promise<T>) => Promise.all(Array.from({ length: 6 }, f));
  const balance = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).threadBalance;
  const raised = async () => (await prisma.giftPool.findUniqueOrThrow({ where: { id: poolId } })).raised;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(poolRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    creatorId = (await prisma.creatorProfile.create({ data: { userId: (await newUser()).id } })).id;
    fan = await newFan(1200);
    friend = await newFan(1200);
    streamId = (await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } })).id;
    poolId = (await open({}, friend)).body.pool.id;
  });

  it('charges once when six copies arrive together', async () => {
    const all = await copies(() => chip({ threads: 50, attemptId: 'attempt-1' }));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(all.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect(all.every((r) => r.body.contributed === 50 && r.body.balance === 1150)).toBe(true);
    expect([await balance(fan), await raised()]).toEqual([1150, 50]);
  });

  it('fills the pool once when the copies are the chip that finishes it', async () => {
    const all = await copies(() => chip({ threads: 500, attemptId: 'attempt-1' }));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(all.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect(await balance(fan)).toBe(700);
    expect(await prisma.gift.count({ where: { poolId } })).toBe(1);
    expect((await prisma.creatorProfile.findUniqueOrThrow({ where: { id: creatorId } })).threadBalance).toBe(500);
  });

  it('gives the first answer after the coins ran out and the pool filled', async () => {
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 50 } });
    await chip({ threads: 50, attemptId: 'attempt-1' });
    await chip({ threads: 450 }, friend);
    expect(await chip({ threads: 50, attemptId: 'attempt-1' })).toMatchObject({
      status: 200, body: { duplicate: true, contributed: 50, balance: 0, fired: true, pool: { status: 'FIRED' } },
    });
  });

  it('knows a chip again that was cut down to what was missing', async () => {
    await chip({ threads: 400 }, friend);
    expect((await chip({ threads: 300, attemptId: 'attempt-1' })).body.contributed).toBe(100);
    expect((await chip({ threads: 300, attemptId: 'attempt-1' })).body).toMatchObject({ duplicate: true, contributed: 100 });
    expect(await balance(fan)).toBe(1100);
  });

  it('refuses one id for a different chip, and keeps ids separate per person', async () => {
    await chip({ threads: 50, attemptId: 'attempt-1' });
    expect((await chip({ threads: 25, attemptId: 'attempt-1' })).status).toBe(409);
    expect((await chip({ threads: 50, attemptId: 'attempt-1' }, fan, 'another-pool')).status).toBe(409);
    expect((await chip({ threads: 50, attemptId: 'attempt-1' }, friend)).body.duplicate).toBeUndefined();
    expect([await balance(fan), await raised()]).toEqual([1150, 100]);
  });

  it('charges each new press, and each chip without an id', async () => {
    await chip({ threads: 50, attemptId: 'attempt-1' });
    await chip({ threads: 50, attemptId: 'attempt-2' });
    await chip({ threads: 50 });
    await chip({ threads: 50 });
    expect([await balance(fan), await raised()]).toEqual([1000, 200]);
  });

  it('lets a refused chip go through later with the same id', async () => {
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 10 } });
    expect((await chip({ threads: 50, attemptId: 'attempt-1' })).status).toBe(402);
    await prisma.user.update({ where: { id: fan }, data: { threadBalance: 50 } });
    expect((await chip({ threads: 50, attemptId: 'attempt-1' })).body).toMatchObject({ success: true, balance: 0 });
  });

  it('opens one pool for six copies, and never a second one for a late repeat', async () => {
    await post(`/${poolId}/close`, {}, friend);
    const all = await copies(() => open({ attemptId: 'attempt-1' }));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    expect(new Set(all.map((r) => r.body.pool.id)).size).toBe(1);
    await post(`/${all[0].body.pool.id}/close`, {});
    expect((await open({ attemptId: 'attempt-1' })).body).toMatchObject({ duplicate: true, pool: { id: all[0].body.pool.id, status: 'CLOSED' } });
    expect((await open({ attemptId: 'attempt-1', giftType: 'diamond' })).status).toBe(409);
    expect(await prisma.giftPool.count({ where: { streamId } })).toBe(2);
  });

  it('still says someone else already started one', async () => {
    expect(await open({ attemptId: 'attempt-1' })).toMatchObject({ status: 409, body: { code: 'POOL_ALREADY_OPEN' } });
  });
});
