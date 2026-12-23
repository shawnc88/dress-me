import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// A migrated throwaway LOCAL database only, like the other *.db tests.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('gifts from one show (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express'), jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { threadRouter } = await import('../../server/src/routes/threads');
  const { errorHandler } = await import('../../server/src/middleware/error');
  let server: any, n = 0;
  const user = () => { const id = `gr_${Date.now()}_${++n}`; return prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } }); };
  const read = async (as: string, q: string) => { const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/received${q}`, { headers: { authorization: `Bearer ${jwt.sign({ userId: as, role: 'VIEWER' }, env.JWT_SECRET, { algorithm: 'HS256' })}` } }); return { status: r.status, cache: r.headers.get('cache-control'), body: (await r.json()) as any }; };
  beforeAll(async () => { const app = express(); app.use(express.json()); app.use(threadRouter); app.use(errorHandler); await new Promise<void>((ok) => { server = app.listen(0, '127.0.0.1', () => ok()); }); });
  afterAll(async () => { server?.close(); await prisma.$disconnect(); });

  it('shows only the creator their own, and changes nothing', async () => {
    const [host, other, fan] = [await user(), await user(), await user()];
    const [mine, theirs] = [await prisma.creatorProfile.create({ data: { userId: host.id, category: 'music' } }), await prisma.creatorProfile.create({ data: { userId: other.id, category: 'art' } })];
    const s = await prisma.stream.create({ data: { creatorId: mine.id, title: 'x', category: 'music' } });
    await prisma.gift.create({ data: { streamId: s.id, creatorId: mine.id, senderId: fan.id, giftType: 'rose', threads: 100, quantity: 10 } });
    const before = await prisma.creatorProfile.findUnique({ where: { id: mine.id } });
    const got = await read(host.id, `?streamId=${s.id}`);
    expect(got).toMatchObject({ status: 200, cache: 'private, no-store', body: { total: 10, items: [{ giftType: 'rose', quantity: 10, club: false, sender: { id: fan.id } }] } });
    expect(await prisma.creatorProfile.findUnique({ where: { id: mine.id } })).toEqual(before);
    expect((await read(other.id, `?streamId=${s.id}`)).body).toEqual({ items: [], total: 0 });
    expect((await read(fan.id, `?streamId=${s.id}`)).status).toBe(403);
    expect((await read(host.id, '')).status).toBe(400);
    void theirs;
  });
});
