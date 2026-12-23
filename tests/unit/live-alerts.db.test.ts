import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Same rule as the other *.db tests: a migrated throwaway LOCAL database only.
// Proves the lock and the stored-data queries, which the mocked test cannot.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

const h = vi.hoisted(() => ({ emits: [] as { room: string; row: any }[], push: vi.fn(async (_userId: string, _payload: any): Promise<boolean> => true) }));
vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (_: string, row: any) => h.emits.push({ room, row }) }) },
}));
// Not through index.ts for these: asked for twice at once, vitest hands out the
// real one, which starts a server.
vi.mock('../../server/src/services/notifications', async (original) => ({
  ...(await original<any>()),
  emitNotifications: (rows: any[]) => { for (const row of rows) h.emits.push({ room: `user:${row.userId}`, row }); },
  deliverNotification: (row: any) => { void h.push(row.userId, row); h.emits.push({ room: `user:${row.userId}`, row }); },
}));
// Other test files share this database: only the people made here have phones.
vi.mock('../../server/src/services/pushNotifications', async (original) => {
  const real = await original<any>();
  return {
    sendPushToUser: h.push,
    ringUser: h.push,
    peopleWithPush: async (ids?: string[]) => new Set([...(await real.peopleWithPush(ids))].filter((id: any) => id.startsWith('la_'))),
  };
});
vi.mock('../../server/src/utils/moderation', async (original) => ({ ...(await original<any>()), LISTED_PERSON: { username: 'nobody' } }));
vi.mock('../../server/src/services/email', () => ({ sendOwnerEmail: vi.fn(async () => {}) }));

describe.skipIf(!isLocal)('one loud alert per creator (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { notifyCreatorLive } = await import('../../server/src/services/smartPush');
  const { alertOwners } = await import('../../server/src/services/ownerAlerts');

  let n = 0;
  let fan: string;
  let owner: string;
  let creatorId: string;
  const newUser = async (role: 'VIEWER' | 'CREATOR' | 'ADMIN' = 'VIEWER') => {
    const id = `la_${Date.now()}_${++n}`;
    await prisma.user.create({ data: { id, role, email: `${id}@test.local`, username: id, displayName: id, passwordHash: 'x' } });
    return id;
  };
  const newShow = async () => (await prisma.stream.create({ data: { creatorId, title: 't', status: 'LIVE' } })).id;
  const goLive = (streamId: string) => notifyCreatorLive(creatorId, 'Maya', 't', streamId);
  const rung = (id: string) => h.push.mock.calls.filter((c: any) => c[0] === id).length;
  const cards = (id: string) => h.emits.filter((e) => e.room === `user:${id}`).length;

  beforeEach(async () => {
    fan = await newUser();
    await prisma.pushDevice.create({ data: { userId: fan, platform: 'ios', pushToken: `t_${fan}` } });
    owner = await newUser('ADMIN');
    creatorId = (await prisma.creatorProfile.create({ data: { userId: await newUser('CREATOR') } })).id;
    await prisma.userFollow.create({ data: { followerId: fan, creatorId } });
    h.emits.length = 0;
    h.push.mockClear();
  });
  afterAll(() => prisma.$disconnect());

  it('three lives: one push and one bell row, three drop-downs; owners get all three', async () => {
    for (let i = 0; i < 3; i++) {
      const s = await newShow();
      await goLive(s);
      await alertOwners({ type: 'owner_live', title: 't', body: 'b', path: `/stream/${s}`, action: 'x', live: { kind: 'live', streamId: s } as any });
    }
    await vi.waitFor(() => expect(cards(fan)).toBe(3));
    expect(rung(fan)).toBe(1);
    expect(await prisma.notification.count({ where: { userId: fan } })).toBe(1);
    expect(rung(owner)).toBe(3);
    expect(await prisma.notification.count({ where: { userId: owner } })).toBe(3);
  });

  it('two shows starting at the same instant ring once', async () => {
    const shows = await Promise.all([newShow(), newShow()]);
    await Promise.all([...shows, ...shows].map(goLive)); // and Mux says each one twice
    await vi.waitFor(() => expect(cards(fan)).toBe(2));
    expect(rung(fan)).toBe(1);
    expect(await prisma.notificationDelivery.count({ where: { userId: fan } })).toBe(2);
  });

  it('rings for the show they said yes to, and again after six hours', async () => {
    await goLive(await newShow());
    const booked = await newShow();
    await prisma.streamRsvp.create({ data: { streamId: booked, userId: fan } });
    await goLive(booked);
    expect(rung(fan)).toBe(2);
    await goLive(await newShow());
    expect(rung(fan)).toBe(2);
    const back = (ms: number) => prisma.notificationDelivery.updateMany({ where: { userId: fan }, data: { sentAt: new Date(Date.now() - ms) } });
    await back(6 * 3600_000 - 60_000);
    await goLive(await newShow());
    expect(rung(fan)).toBe(2);
    await back(6 * 3600_000 + 60_000);
    await goLive(await newShow());
    expect(rung(fan)).toBe(3);
  });
});
