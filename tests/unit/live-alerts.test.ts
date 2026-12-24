import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: {} as any,
  emits: [] as { room: string; event: string; row: any }[],
  push: vi.fn(async (_userId: string, _payload: any): Promise<boolean> => true),
  night: false,
}));

vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (event: string, row: any) => h.emits.push({ room, event, row }) }) },
}));
// Not through index.ts for these: asked for twice at once, vitest hands out the
// real one, which starts a server.
vi.mock('../../server/src/services/notifications', async (original) => ({
  ...(await original<any>()),
  emitNotifications: (rows: any[]) => { for (const row of rows) h.emits.push({ room: `user:${row.userId}`, event: 'notification:new', row }); },
}));
vi.mock('../../server/src/services/pushNotifications', () => ({
  sendPushToUser: h.push,
  ringUser: h.push,
  peopleWithPush: async (ids?: string[]) => new Set(h.db.devices.filter((id: string) => !ids || ids.includes(id))),
}));
// The clock on the wall must not decide these tests; lateAtNight has its own below.
vi.mock('../../server/src/services/liveAlerts', async (original) => ({ ...(await original<any>()), lateAtNight: () => h.night }));
vi.mock('../../server/src/services/email', () => ({ sendOwnerEmail: vi.fn(async () => {}) }));
vi.mock('../../server/src/services/fanGrants', () => ({ getActiveFanSubGrant: async () => h.db.grant }));
vi.mock('../../server/src/utils/prisma', () => {
  const inList = (where: any) => (r: any) => !where.userId?.in || where.userId.in.includes(r.userId);
  const aboutRoom = (where: any) => (r: any) =>
    [where, ...(where.AND ?? [])].every((w: any) => !w.data || r.data?.[w.data.path[0]] === w.data.equals);
  const after = (where: any) => (r: any) => {
    const since = (where.sentAt ?? where.createdAt)?.gt;
    return !since || r.at > since.getTime();
  };
  const told = (data: any) => {
    const row = { id: `d${h.db.deliveries.length}`, at: Date.now(), ...data, type: data.notificationType, get sentAt() { return new Date(this.at); } };
    h.db.deliveries.push(row);
    return row;
  };
  const deliveries = {
    findMany: async ({ where }: any) =>
      h.db.deliveries.filter((d: any) => where.notificationType.in.includes(d.type) && inList(where)(d) && aboutRoom(where)(d) && after(where)(d)),
    findFirst: async ({ where }: any) =>
      h.db.deliveries.find((d: any) =>
        (where.notificationType.in ?? [where.notificationType]).includes(d.type) && (!where.userId || d.userId === where.userId) && aboutRoom(where)(d)) ?? null,
    create: async ({ data }: any) => told(data),
    createManyAndReturn: async ({ data }: any) => data.map(told),
    updateMany: async ({ where, data }: any) =>
      h.db.deliveries.filter((d: any) => where.id === d.id).forEach((d: any) => { d.type = d.notificationType = data.notificationType; }),
  };
  const add = (data: any) => {
    const row = { id: `n${h.db.rows.length}`, at: Date.now(), ...data };
    h.db.rows.push(row);
    return row;
  };
  // One transaction at a time, as the lock makes them for one room.
  let last: Promise<unknown> = Promise.resolve();
  const prisma: any = {
    $transaction: (work: any) => (last = last.catch(() => {}).then(() => work(prisma))),
    $executeRaw: async () => 1,
    ageCheck: { findMany: async () => [] },
    creatorProfile: { findUnique: async () => h.db.creator },
    userFollow: { findMany: async () => h.db.follows.map((followerId: string) => ({ followerId })) },
    streamRsvp: { findMany: async () => h.db.rsvps.map((userId: string) => ({ userId })) },
    userBlock: { findMany: async () => h.db.blocks },
    user: {
      findMany: async ({ where }: any) =>
        where.role === 'ADMIN' ? [{ id: 'owner', email: 'owner@test.local' }] : (where.id?.in ?? h.db.people).map((id: string) => ({ id })),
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
        h.db.rows.filter((r: any) => r.type === where.type && inList(where)(r) && aboutRoom(where)(r) && after(where)(r)),
    },
    stream: {
      findMany: async ({ where }: any) => (where.status === 'SCHEDULED' ? h.db.upcoming : h.db.earlier),
      findUnique: async () => ({ endedAt: h.db.endedAt, streamType: 'PUBLIC' }),
    },
    fanSubscription: { findUnique: async () => h.db.sub },
  };
  return { prisma };
});

const { notifyCreatorLive, notifyShowsStartingSoon } = await import('../../server/src/services/smartPush');
const { alertOwners } = await import('../../server/src/services/ownerAlerts');
const { avatarLink, preferencesAllow, thisLiveSince } = await import('../../server/src/services/liveAlerts');
const { lateAtNight } = await vi.importActual<typeof import('../../server/src/services/liveAlerts')>('../../server/src/services/liveAlerts');
const { canWatchStream } = await import('../../server/src/services/streamAccess');

const prefs = (userId: string, over = {}) => ({ userId, creatorLive: true, quietHoursStart: null, quietHoursEnd: null, ...over });
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  h.db = {
    creator: { userId: 'maya', user: { hiddenFromPublic: false, deletedAt: null, username: 'maya', displayName: 'Maya', avatarUrl: 'https://x.test/a.jpg' } },
    follows: ['fan'], rsvps: [], devices: ['fan', 'guest', 'owner', 'maya'], people: [], earlier: [{ status: 'ENDED', startedAt: new Date(0), endedAt: new Date(1) }], blocks: [], prefs: [], deliveries: [], rows: [], upcoming: [], sub: null, grant: null, endedAt: null,
  };
  h.emits.length = 0;
  h.night = false;
  h.push.mockReset().mockResolvedValue(true);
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

  it('is one alert when the same go-live arrives several times at once', async () => {
    await Promise.all([1, 2, 3].map(() => notifyCreatorLive('c1', 'Maya', 'One', 's1')));
    expect(h.db.rows.map((r: any) => r.userId)).toEqual(['fan', 'guest']);
    expect(h.push).toHaveBeenCalledTimes(2);
  });

  it('is a new alert when the room comes back after a real break', async () => {
    const hour = 60 * 60_000;
    const age = (ms: number) => [...h.db.rows, ...h.db.deliveries].forEach((r: any) => { r.at -= ms; });
    const live = { kind: 'live', streamId: 's1' } as any;
    const goLive = async () => {
      await notifyCreatorLive('c1', 'Maya', 'One', 's1');
      await alertOwners({ type: 'owner_live', title: 't', body: 'b', path: '/stream/s1', action: 'x', live });
      return h.db.rows.length;
    };
    expect(await goLive()).toBe(3);
    // Dropped five minutes ago, after three hours on air: the same live.
    age(3 * hour);
    h.db.endedAt = new Date(Date.now() - 5 * 60_000);
    expect(await goLive()).toBe(3);
    // Stopped, and back an hour later: a new one for owners, and still only
    // once. Fans were rung three hours before that, so their phones stay quiet.
    age(hour);
    h.db.endedAt = new Date(Date.now() - hour);
    expect(await goLive()).toBe(4);
    expect(await goLive()).toBe(4);
    expect(h.push).toHaveBeenCalledTimes(2 + 2); // two fans, and the owner twice
    // Six hours after the first ring it counts as news again.
    age(2 * hour);
    h.db.endedAt = new Date(Date.now() - 2 * hour);
    expect(await goLive()).toBe(7);
    // A room whose end was never reported is not silent for ever.
    expect(thisLiveSince(null, 100 * hour).getTime()).toBe(88 * hour);
  });

  it('comes through after the 15 minute reminder, which is its own kind', async () => {
    h.db.upcoming = [{ id: 's1', title: 'One', creatorId: 'c1' }];
    h.db.rsvps = ['fan'];
    await notifyShowsStartingSoon();
    await notifyShowsStartingSoon();
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.db.rows.filter((r: any) => r.userId === 'fan').map((r: any) => r.data.kind)).toEqual(['soon', 'live']);
  });

  it('sends the reminder once, to owners and to people who said yes, not to followers or across a block', async () => {
    h.db.upcoming = [{ id: 's1', title: 'One', creatorId: 'c1' }];
    h.db.follows = ['fan', 'follower', 'owner', 'blocked'];
    h.db.rsvps = ['fan', 'owner', 'blocked'];
    h.db.blocks = [{ blockerId: 'blocked', blockedId: 'maya' }];
    await notifyShowsStartingSoon();
    await settle();
    await notifyShowsStartingSoon();
    await settle();
    expect(h.db.rows.map((r: any) => `${r.userId} ${r.type}`).sort()).toEqual(['fan stream_live', 'owner owner_show_soon']);
  });

  it('rings once for three lives in a quarter of an hour, and still drops down in an open app', async () => {
    for (const s of ['s1', 's2', 's3']) await notifyCreatorLive('c1', 'Maya', 'Take', s);
    await settle();
    const forFan = h.emits.filter((e) => e.room === 'user:fan');
    expect(h.push.mock.calls.filter((c: any) => c[0] === 'fan')).toHaveLength(1);
    expect(h.db.rows.filter((r: any) => r.userId === 'fan')).toHaveLength(1);
    expect(forFan.map((e) => e.row.data.streamId)).toEqual(['s1', 's2', 's3']);
    expect(new Set(forFan.map((e) => e.row.id)).size).toBe(3);
    expect(forFan[2].row).toMatchObject({ userId: 'fan', type: 'stream_live', isRead: true, data: { kind: 'live' } });
    expect(Number.isNaN(Date.parse(new Date(forFan[2].row.createdAt).toISOString()))).toBe(false);
    // A reconnect of the third one is not a fourth card.
    await notifyCreatorLive('c1', 'Maya', 'Take', 's3');
    await settle();
    expect(h.emits.filter((e) => e.room === 'user:fan')).toHaveLength(3);
  });

  it('always rings someone who said yes to this show, once', async () => {
    await notifyCreatorLive('c1', 'Maya', 'Test', 's1');
    h.db.rsvps = ['fan'];
    await notifyCreatorLive('c1', 'Maya', 'The show', 's2');
    await notifyCreatorLive('c1', 'Maya', 'The show', 's2');
    h.db.rsvps = [];
    await notifyCreatorLive('c1', 'Maya', 'After', 's3');
    const rung = (id: string) => h.push.mock.calls.filter((c: any) => c[0] === id).map((c: any) => c[1].url);
    expect(rung('fan')).toEqual(['/stream/s1', '/stream/s2']);
    expect(rung('guest')).toEqual(['/stream/s1']);
  });

  it('counts six hours, and each creator apart', async () => {
    const minute = 60_000;
    const age = (ms: number) => [...h.db.rows, ...h.db.deliveries].forEach((r: any) => { r.at -= ms; });
    const rings = async (creator: string, stream: string) => {
      h.push.mockClear();
      await notifyCreatorLive(creator, 'X', 't', stream);
      return h.push.mock.calls.length;
    };
    expect(await rings('c1', 's1')).toBe(2);
    age(359 * minute);
    expect(await rings('c1', 's2')).toBe(0);
    expect(await rings('c2', 's3')).toBe(2);
    age(2 * minute); // 6 h 1 min since the last ring; the silent one in between does not count
    expect(await rings('c1', 's4')).toBe(2);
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

  it('says whether an owner alert was saved, without ever throwing', async () => {
    const alert = { type: 'owner_age' as const, title: 't', body: 'b', path: '/admin', action: 'x' };
    expect(await alertOwners(alert)).toBe(true);
    h.db = null as any; // the database is gone
    expect(await alertOwners(alert)).toBe(false);
  });
});

describe('while the community is small', () => {
  const crowd = (n: number, p = 'p') => Array.from({ length: n }, (_, i) => `${p}${i}`);

  it('rings every phone up to 500, and past that only fans', async () => {
    h.db.devices = ['fan', ...crowd(499)];
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.push).toHaveBeenCalledTimes(500);
    h.db.devices = ['fan', ...crowd(500)];
    h.push.mockClear();
    await notifyCreatorLive('c2', 'Theo', 'Two', 's2');
    expect(h.push.mock.calls.map((c) => c[0])).toEqual(['fan']);
  });

  it('writes list rows for people without phone alerts up to 500 people, and past that none', async () => {
    h.db.devices = ['fan'];
    h.db.people = crowd(500);
    await notifyCreatorLive('c1', 'Maya', 'One', 's1');
    expect(h.db.rows).toHaveLength(501);
    expect(h.push).toHaveBeenCalledTimes(1);
    h.db.people = crowd(501);
    await notifyCreatorLive('c2', 'Theo', 'Two', 's2');
    expect(h.db.rows.slice(501).map((r: any) => r.userId)).toEqual(['fan']);
  });
});

describe('late at night, US Eastern', () => {
  it('is 10 pm to 8 am, in winter and in summer', () => {
    const at = (iso: string) => lateAtNight(new Date(iso));
    // Winter: Eastern is UTC-5.
    expect(at('2026-01-15T02:59:59Z')).toBe(false); // 9:59 pm
    expect(at('2026-01-15T03:00:00Z')).toBe(true); // 10 pm
    expect(at('2026-01-15T05:00:00Z')).toBe(true); // midnight
    expect(at('2026-01-15T12:59:59Z')).toBe(true); // 7:59 am
    expect(at('2026-01-15T13:00:00Z')).toBe(false); // 8 am
    // Summer: UTC-4.
    expect(at('2026-07-15T01:59:59Z')).toBe(false);
    expect(at('2026-07-15T02:00:00Z')).toBe(true);
    expect(at('2026-07-15T11:59:59Z')).toBe(true);
    expect(at('2026-07-15T12:00:00Z')).toBe(false);
  });

  it('moves with the clocks on the days they change', () => {
    // Clocks go forward on March 8, 2026 and back on November 1, 2026.
    expect(lateAtNight(new Date('2026-03-07T12:30:00Z'))).toBe(true); // 7:30 am, before
    expect(lateAtNight(new Date('2026-03-08T12:30:00Z'))).toBe(false); // 8:30 am, after
    expect(lateAtNight(new Date('2026-10-31T12:30:00Z'))).toBe(false); // 8:30 am, before
    expect(lateAtNight(new Date('2026-11-01T12:30:00Z'))).toBe(true); // 7:30 am, after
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
