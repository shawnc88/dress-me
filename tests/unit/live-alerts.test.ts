import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: {} as any,
  emits: [] as { room: string; event: string; row: any }[],
  push: vi.fn(async () => {}),
}));

vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (event: string, row: any) => h.emits.push({ room, event, row }) }) },
}));
vi.mock('../../server/src/services/pushNotifications', () => ({ sendPushToUser: h.push }));
vi.mock('../../server/src/services/email', () => ({ sendOwnerEmail: vi.fn(async () => {}) }));
vi.mock('../../server/src/services/fanGrants', () => ({ getActiveFanSubGrant: async () => h.db.grant }));
vi.mock('../../server/src/utils/prisma', () => {
  const inList = (where: any) => (r: any) => !where.userId?.in || where.userId.in.includes(r.userId);
  const aboutRoom = (where: any) => (r: any) => !where.data || r.data?.streamId === where.data.equals;
  const deliveries = {
    findMany: async ({ where }: any) =>
      h.db.deliveries.filter((d: any) => d.type === where.notificationType && inList(where)(d) && aboutRoom(where)(d)),
    findFirst: async ({ where }: any) =>
      h.db.deliveries.find((d: any) => d.type === where.notificationType && d.userId === where.userId && aboutRoom(where)(d)) ?? null,
    create: async ({ data }: any) => h.db.deliveries.push({ ...data, type: data.notificationType }),
    createMany: async ({ data }: any) => data.forEach((d: any) => h.db.deliveries.push({ ...d, type: d.notificationType })),
  };
  const add = (data: any) => {
    const row = { id: `n${h.db.rows.length}`, ...data };
    h.db.rows.push(row);
    return row;
  };
  return {
    prisma: {
      creatorProfile: { findUnique: async () => h.db.creator },
      userFollow: { findMany: async () => h.db.follows.map((followerId: string) => ({ followerId })) },
      streamRsvp: { findMany: async () => [] },
      pushDevice: { findMany: async () => h.db.devices.map((userId: string) => ({ userId })) },
      userBlock: { findMany: async () => h.db.blocks },
      user: {
        findMany: async ({ where }: any) =>
          where.role === 'ADMIN' ? [{ id: 'owner', email: 'owner@test.local' }] : where.id.in.map((id: string) => ({ id })),
      },
      notificationPreference: {
        findMany: async () => h.db.prefs,
        findUnique: async ({ where }: any) => h.db.prefs.find((p: any) => p.userId === where.userId) ?? null,
      },
      notificationDelivery: deliveries,
      notification: {
        create: async ({ data }: any) => add(data),
        createManyAndReturn: async ({ data }: any) => data.map(add),
        findMany: async ({ where }: any) =>
          h.db.rows.filter((r: any) => r.type === where.type && inList(where)(r) && aboutRoom(where)(r)),
      },
      stream: { findMany: async () => h.db.upcoming },
      fanSubscription: { findUnique: async () => h.db.sub },
    },
  };
});

const { notifyCreatorLive, notifyShowsStartingSoon } = await import('../../server/src/services/smartPush');
const { alertOwners } = await import('../../server/src/services/ownerAlerts');
const { avatarLink, preferencesAllow } = await import('../../server/src/services/liveAlerts');
const { canWatchStream } = await import('../../server/src/services/streamAccess');

const prefs = (userId: string, over = {}) => ({ userId, creatorLive: true, quietHoursStart: null, quietHoursEnd: null, ...over });
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  h.db = {
    creator: { userId: 'maya', user: { hiddenFromPublic: false, username: 'maya', displayName: 'Maya', avatarUrl: 'https://x.test/a.jpg' } },
    follows: ['fan'], devices: ['fan', 'guest', 'owner', 'maya'], blocks: [], prefs: [], deliveries: [], rows: [], upcoming: [], sub: null, grant: null,
  };
  h.emits.length = 0;
  h.push.mockClear();
});

describe('going live', () => {
  it('reaches each open app once, with what the card needs and no playback id', async () => {
    await notifyCreatorLive('c1', 'Maya', 'Evening set', 's1');
    await settle();
    expect(h.emits.map((e) => [e.room, e.event])).toEqual([['user:fan', 'notification:new'], ['user:guest', 'notification:new']]);
    expect(h.emits[0].row.id).toBe('n0');
    expect(h.emits[0].row.data).toMatchObject({
      kind: 'live', streamId: 's1', streamTitle: 'Evening set', creatorUsername: 'maya', creatorName: 'Maya', creatorAvatarUrl: 'https://x.test/a.jpg', follows: true,
    });
    expect(h.emits[1].row.data.follows).toBe(false);
    expect(JSON.stringify(h.emits)).not.toMatch(/playback|m3u8/i);
    expect(h.push).toHaveBeenCalledTimes(2);
  });

  it('is one alert per room: a second creator gets through, a reconnect does not', async () => {
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    await notifyCreatorLive('c2', 'Theo', 'Two', 's2');
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.db.rows.filter((r: any) => r.userId === 'fan').map((r: any) => r.data.streamId)).toEqual(['s1', 's2']);
  });

  it('comes through after the 15 minute reminder, which is its own kind', async () => {
    h.db.upcoming = [{ id: 's1', title: 'One', creatorId: 'c1' }];
    await notifyShowsStartingSoon();
    await notifyShowsStartingSoon();
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.db.rows.filter((r: any) => r.userId === 'fan').map((r: any) => r.data.kind)).toEqual(['soon', 'live']);
  });

  it('respects blocks, the off switch and quiet hours, reminder included', async () => {
    h.db.follows = ['fan', 'blocked', 'off', 'asleep'];
    h.db.blocks = [{ blockerId: 'blocked', blockedId: 'maya' }];
    const hour = new Date().getUTCHours();
    h.db.prefs = [prefs('off', { creatorLive: false }), prefs('asleep', { quietHoursStart: hour, quietHoursEnd: (hour + 2) % 24 })];
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.db.rows.map((r: any) => r.userId)).toEqual(['fan', 'guest']);
    expect(preferencesAllow(prefs('off', { creatorLive: false }) as any, 'creator_live_soon')).toBe(false);
    expect(preferencesAllow(prefs('x', { quietHoursStart: 22, quietHoursEnd: 7 }) as any, 'creator_live', 3)).toBe(false);
    expect(preferencesAllow(prefs('x', { quietHoursStart: 22, quietHoursEnd: 7 }) as any, 'creator_live', 12)).toBe(true);
  });

  it('gives owners the same card once per room', async () => {
    const alert = { type: 'owner_live' as const, title: 't', body: 'b', path: '/stream/s1', action: 'x', live: { kind: 'live', streamId: 's1' } as any };
    await alertOwners(alert);
    await alertOwners(alert);
    expect(h.db.rows).toHaveLength(1);
    expect(h.db.rows[0]).toMatchObject({ userId: 'owner', data: { url: '/stream/s1', kind: 'live', streamId: 's1' } });
  });
});

describe('what may be sent', () => {
  it('a photo goes as a link, never as raw data', () => {
    expect(avatarLink('data:image/png;base64,AAAA')).toBeNull();
    expect(avatarLink('stored:12')).toBeNull();
    expect(avatarLink('https://x.test/a.jpg')).toBe('https://x.test/a.jpg');
  });

  it('members-only rooms open to members, gifted members, the creator and owners', async () => {
    const room = { streamType: 'PREMIUM', creatorId: 'c1', creator: { userId: 'maya' } };
    const fan = { userId: 'fan', role: 'VIEWER' };
    expect(await canWatchStream({ ...room, streamType: 'PUBLIC' }, undefined)).toBe(true);
    expect(await canWatchStream(room, undefined)).toBe(false);
    expect(await canWatchStream(room, fan)).toBe(false);
    expect(await canWatchStream(room, { userId: 'maya', role: 'CREATOR' })).toBe(true);
    expect(await canWatchStream(room, { userId: 'o', role: 'ADMIN' })).toBe(true);
    h.db.sub = { status: 'CANCELED' };
    expect(await canWatchStream(room, fan)).toBe(false);
    h.db.sub = { status: 'ACTIVE' };
    expect(await canWatchStream(room, fan)).toBe(true);
    h.db.sub = null;
    h.db.grant = { tierName: 'VIP' };
    expect(await canWatchStream(room, fan)).toBe(true);
  });
});
