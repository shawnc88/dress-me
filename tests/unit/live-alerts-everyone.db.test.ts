import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Who hears about a live, how loudly, and who is shown as new. A migrated
// throwaway LOCAL database only, like the other *.db tests.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;

const h = vi.hoisted(() => ({
  emits: [] as { room: string; row: any }[],
  ring: vi.fn(async (_userId: string, _payload: any): Promise<boolean> => true),
  night: false,
}));
vi.mock('../../server/src/index', () => ({
  io: { to: (room: string) => ({ emit: (_: string, row: any) => h.emits.push({ room, row }) }) },
}));
// Not through index.ts for these: asked for twice at once, vitest hands out the
// real one, which starts a server.
vi.mock('../../server/src/services/notifications', async (original) => ({
  ...(await original<any>()),
  emitNotifications: (rows: any[]) => { for (const row of rows) h.emits.push({ room: `user:${row.userId}`, row }); },
}));
// Nothing leaves this machine: which phones exist is real, ringing them is not.
vi.mock('../../server/src/services/pushNotifications', async (original) => {
  const real = await original<any>();
  return {
    ringUser: h.ring,
    sendPushToUser: vi.fn(async () => {}),
    peopleWithPush: async (ids?: string[]) => new Set([...(await real.peopleWithPush(ids))].filter((id: any) => id.startsWith('ev_'))),
  };
});
vi.mock('../../server/src/services/ownerAlerts', () => ({ alertOwners: async () => {} })); // has its own test
vi.mock('../../server/src/services/email', () => ({ sendOwnerEmail: vi.fn(async () => {}), sendModerationAlert: vi.fn(async () => {}) }));
vi.mock('../../server/src/services/liveAlerts', async (original) => ({ ...(await original<any>()), lateAtNight: () => h.night }));
// Other test files share the database: the public is only the people made here.
vi.mock('../../server/src/utils/moderation', async (original) => {
  const real = await original<any>();
  return { ...real, LISTED_PERSON: { ...real.LISTED_PERSON, displayName: { startsWith: 'Everyone' } } };
});

const HOUR = 3600_000;
const SECRET = 'everyone-test-secret';

describe.skipIf(!isLocal)('a live is news for everyone (database)', async () => {
  if (!isLocal) return;
  const { prisma } = await import('../../server/src/utils/prisma');
  const { env } = await import('../../server/src/config/env');
  const { notifyCreatorLive } = await import('../../server/src/services/smartPush');
  const { muxWebhookRouter } = await import('../../server/src/routes/muxWebhook');
  const { creatorRouter } = await import('../../server/src/routes/creators');
  const { feedRouter } = await import('../../server/src/routes/feed');
  const express = (await import('../../server/node_modules/express')).default;
  const jwt = (await import('../../server/node_modules/jsonwebtoken')).default;

  let server: Server, base: string, n = 0;
  const run = Date.now();
  beforeAll(async () => {
    (env as any).MUX_WEBHOOK_SECRET = SECRET;
    const app = express();
    app.use('/mux', muxWebhookRouter);
    app.use(express.json());
    app.use('/creators', creatorRouter);
    app.use('/feed', feedRouter);
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { server.close(); await clear(); await prisma.$disconnect(); });

  const clear = async () => {
    await prisma.user.deleteMany({ where: { displayName: { startsWith: 'Everyone' } } });
    await prisma.ageCheck.deleteMany({ where: { userId: { startsWith: 'ev_' } } });
  };
  const person = async (over: Record<string, any> = {}, phone: 'ios' | 'web' | null = 'ios') => {
    const id = `ev_${run}_${++n}`;
    await prisma.user.create({ data: { id, email: `${id}@test.local`, username: id, displayName: `Everyone ${n}`, passwordHash: 'x', ...over } });
    if (phone === 'ios') await prisma.pushDevice.create({ data: { userId: id, platform: 'ios', pushToken: `tok_${id}` } });
    if (phone === 'web') await prisma.pushSubscription.create({ data: { userId: id, endpoint: `https://push.test/${id}`, p256dh: 'x', auth: 'x' } });
    return id;
  };
  const creator = async (over: Record<string, any> = {}) => {
    const userId = await person({ role: 'CREATOR', ...over }, null);
    // Nobody goes on air, or into the "New here" row, before giving a birth date.
    await prisma.ageCheck.create({ data: { userId, birthDate: new Date('1990-05-01') } });
    return { userId, id: (await prisma.creatorProfile.create({ data: { userId } })).id };
  };
  const show = (creatorId: string, over: Record<string, any> = {}) =>
    prisma.stream.create({ data: { creatorId, title: 'Evening set', status: 'LIVE', startedAt: new Date(), ...over } });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const over = (streamId: string, minutesAgo = 0) => prisma.stream.update({ where: { id: streamId }, data: { status: 'ENDED', endedAt: ago(minutesAgo) } });
  /** On air with an earlier show behind them, so this is not a first. */
  const seasoned = async () => {
    const c = await creator();
    await show(c.id, { status: 'ENDED', startedAt: new Date(Date.now() - 48 * HOUR), endedAt: new Date(Date.now() - 47 * HOUR) });
    return c;
  };
  const goLive = async (creatorId: string) => {
    const s = await show(creatorId);
    await notifyCreatorLive(creatorId, 'Maya', s.title, s.id);
    return s.id;
  };
  const rings = (id: string) => h.ring.mock.calls.filter((c) => c[0] === id).map((c) => c[1]);
  const list = (userId: string) => prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  const records = async (userId: string) =>
    (await prisma.notificationDelivery.findMany({ where: { userId }, orderBy: { sentAt: 'asc' } })).map((d) => d.notificationType);
  const age = (userId: string, ms: number) =>
    prisma.$executeRaw`UPDATE "NotificationDelivery" SET "sentAt" = "sentAt" - ${ms / 1000} * interval '1 second' WHERE "userId" = ${userId}`;
  const FIRST = { title: 'New on Be With Me', body: 'Maya is live for the first time. Come say hi.' };

  beforeEach(async () => {
    await clear();
    await prisma.pushDevice.deleteMany({ where: { userId: { startsWith: 'ev_' } } });
    await prisma.pushSubscription.deleteMany({ where: { userId: { startsWith: 'ev_' } } });
    h.night = false;
    h.emits.length = 0;
    h.ring.mockReset().mockResolvedValue(true);
  });

  describe('1. the first live ever', () => {
    it('says so to people who do not follow, opens the room, and offers Follow; fans hear the usual', async () => {
      const c = await creator();
      const [fan, going, guest] = [await person(), await person(), await person()];
      const s = await show(c.id);
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await prisma.streamRsvp.create({ data: { streamId: s.id, userId: going } });
      await notifyCreatorLive(c.id, 'Maya', s.title, s.id);
      expect(rings(guest)).toEqual([{ ...FIRST, url: `/stream/${s.id}` }]);
      expect((await list(guest))[0]).toMatchObject({ ...FIRST, type: 'stream_live', data: { kind: 'live', streamId: s.id, creatorId: c.id, follows: false, firstLive: true } });
      for (const id of [fan, going]) {
        expect(rings(id)).toEqual([{ title: 'Maya is live now', body: 'Evening set', url: `/stream/${s.id}` }]);
        expect((await list(id))[0].data).toMatchObject({ firstLive: false });
      }
    });

    it('keeps the words over a reconnect, for whoever is new since, and repeats them to nobody', async () => {
      const c = await creator();
      const guest = await person();
      const s = await goLive(c.id);
      const late = await person();
      // Mux: the picture stopped four minutes ago and is back.
      await prisma.stream.update({ where: { id: s }, data: { endedAt: new Date(Date.now() - 4 * 60_000), startedAt: new Date() } });
      await notifyCreatorLive(c.id, 'Maya', 'Evening set', s);
      expect(rings(guest)).toHaveLength(1);
      expect(await list(guest)).toHaveLength(1);
      expect(rings(late)).toEqual([{ ...FIRST, url: `/stream/${s}` }]);
    });

    it('is over once the room comes back after a real break, also after a drop in that second one', async () => {
      const c = await creator();
      const s = await goLive(c.id);
      const back = async (endedMinutesAgo: number) => {
        const someone = await person();
        await prisma.stream.update({ where: { id: s }, data: { endedAt: new Date(Date.now() - endedMinutesAgo * 60_000), startedAt: new Date() } });
        await notifyCreatorLive(c.id, 'Maya', 'Evening set', s);
        return rings(someone)[0].title;
      };
      expect(await back(45)).toBe('Maya is live now');
      expect(await back(3)).toBe('Maya is live now');
    });

    it('is not taken by a show that never went on air, and is not given to the second show', async () => {
      const c = await creator();
      await show(c.id, { status: 'SCHEDULED', startedAt: null, scheduledFor: new Date(Date.now() + HOUR) });
      await show(c.id, { status: 'ENDED', startedAt: null, endedAt: new Date() });
      const guest = await person();
      const s = await goLive(c.id);
      expect(rings(guest)[0]).toMatchObject(FIRST);
      await age(guest, 7 * HOUR);
      await prisma.stream.update({ where: { id: s }, data: { status: 'ENDED', startedAt: ago(7 * 60), endedAt: ago(6 * 60) } });
      await goLive(c.id);
      expect(rings(guest)[1].title).toBe('Maya is live now');
    });

    it('goes on in a new show started right after a crash, for whoever has not heard it', async () => {
      const c = await creator();
      const told = await person();
      const first = await goLive(c.id);
      await prisma.stream.update({ where: { id: first }, data: { startedAt: ago(20) } });
      await over(first, 5);
      const second = await person();
      const again = await goLive(c.id);
      expect(rings(second)).toEqual([{ ...FIRST, url: `/stream/${again}` }]);
      // The phone died: "ended" for that one has not come in, and they are back a third time.
      const third = await person();
      const last = await goLive(c.id);
      expect(rings(third)).toEqual([{ ...FIRST, url: `/stream/${last}` }]);
      // Nobody hears "the first time" twice: no ring, no row, and the card says it plainly.
      expect(rings(told)).toHaveLength(1);
      expect(await list(told)).toHaveLength(1);
      await vi.waitFor(() => expect(h.emits.filter((e) => e.room === `user:${told}`)).toHaveLength(3));
      expect(h.emits.filter((e) => e.room === `user:${told}`).map((e) => e.row.data.firstLive)).toEqual([true, false, false]);
    });

    it('is over half an hour after the last picture, and does not come back with a later restart', async () => {
      const c = await creator();
      const s = await goLive(c.id);
      await prisma.stream.update({ where: { id: s }, data: { startedAt: ago(60) } });
      await over(s, 31);
      const one = await person();
      const second = await goLive(c.id);
      expect(rings(one)[0].title).toBe('Maya is live now');
      await over(second);
      const two = await person();
      await goLive(c.id);
      expect(rings(two)[0].title).toBe('Maya is live now');
    });
  });

  describe('2. later lives', () => {
    it('rings fans every time and everyone else three times in 24 hours, first lives included', async () => {
      const [fan, going, guest] = [await person(), await person(), await person()];
      for (let i = 0; i < 5; i++) {
        const c = i === 0 ? await creator() : await seasoned();
        await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
        const s = await show(c.id);
        await prisma.streamRsvp.create({ data: { streamId: s.id, userId: going } });
        await notifyCreatorLive(c.id, 'Maya', s.title, s.id);
      }
      expect([fan, going, guest].map((id) => rings(id).length)).toEqual([5, 5, 3]);
      // The other two are in the app, in full, and recorded as that.
      expect(await list(guest)).toHaveLength(5);
      await vi.waitFor(() => expect(h.emits.filter((e) => e.room === `user:${guest}`)).toHaveLength(5));
      expect(await records(guest)).toEqual(['creator_live', 'creator_live', 'creator_live', 'creator_live_in_app', 'creator_live_in_app']);
    });

    it('frees a place 24 hours after each ring, not at midnight', async () => {
      const guest = await person();
      for (let i = 0; i < 3; i++) { await goLive((await seasoned()).id); await age(guest, HOUR); }
      await age(guest, 20.9 * HOUR); // the oldest is 23.9 hours old
      await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(3);
      await age(guest, 0.2 * HOUR); // 24.1
      await goLive((await seasoned()).id);
      await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(4);
    });

    it('alerts from people they follow do not use up the three', async () => {
      const someone = await person();
      for (let i = 0; i < 4; i++) {
        const c = await seasoned();
        await prisma.userFollow.create({ data: { followerId: someone, creatorId: c.id } });
        await goLive(c.id);
      }
      for (let i = 0; i < 4; i++) await goLive((await seasoned()).id);
      expect(rings(someone)).toHaveLength(4 + 3);
    });

    it('ten creators starting at the same moment, each said twice, still ring three times', async () => {
      const guest = await person();
      const shows = await Promise.all(Array.from({ length: 10 }, async () => {
        const c = await seasoned();
        return { c, s: await show(c.id) };
      }));
      await Promise.all([...shows, ...shows].map(({ c, s }) => notifyCreatorLive(c.id, 'Maya', s.title, s.id)));
      expect(rings(guest)).toHaveLength(3);
      expect(await list(guest)).toHaveLength(10);
      expect((await records(guest)).filter((t) => t === 'creator_live')).toHaveLength(3);
    });

    it('counts only phones that really rang', async () => {
      const guest = await person();
      h.ring.mockResolvedValue(false); // Apple says the app is gone, say
      for (let i = 0; i < 3; i++) await goLive((await seasoned()).id);
      expect(await records(guest)).toEqual(Array(3).fill('creator_live_in_app'));
      h.ring.mockReset().mockResolvedValue(true);
      for (let i = 0; i < 4; i++) await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(3);
    });
  });

  describe('3. late at night', () => {
    it('rings only fans; the rest find it in the app, and a reconnect in the morning does not ring them', async () => {
      h.night = true;
      const c = await creator();
      const [fan, going, guest] = [await person(), await person(), await person()];
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      const s = await show(c.id);
      await prisma.streamRsvp.create({ data: { streamId: s.id, userId: going } });
      await notifyCreatorLive(c.id, 'Maya', s.title, s.id);
      expect([fan, going, guest].map((id) => rings(id).length)).toEqual([1, 1, 0]);
      expect((await list(guest))[0]).toMatchObject({ ...FIRST, isRead: false });
      h.night = false;
      await notifyCreatorLive(c.id, 'Maya', s.title, s.id);
      expect(rings(guest)).toHaveLength(0);
      // Nothing was used up: three rings are left for the day.
      for (let i = 0; i < 4; i++) await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(3);
    });

    it('own switches and quiet hours win, for fans too', async () => {
      const c = await creator();
      const [off, quiet] = [await person(), await person()];
      const hour = new Date().getUTCHours();
      await prisma.notificationPreference.create({ data: { userId: off, creatorLive: false } });
      await prisma.notificationPreference.create({ data: { userId: quiet, quietHoursStart: hour, quietHoursEnd: (hour + 2) % 24 } });
      for (const followerId of [off, quiet]) await prisma.userFollow.create({ data: { followerId, creatorId: c.id } });
      await goLive(c.id);
      await goLive((await seasoned()).id);
      expect(h.ring).not.toHaveBeenCalled();
      expect([...(await list(off)), ...(await list(quiet))]).toEqual([]);
    });
  });

  describe('4. people without phone alerts', () => {
    it('get one row in the list, recorded as in the app only; a browser with alerts on is rung', async () => {
      const c = await creator();
      const [none, browser, fan] = [await person({}, null), await person({}, 'web'), await person({}, null)];
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await goLive(c.id);
      await goLive(c.id); // again within six hours: drops down only
      expect(await list(none)).toHaveLength(1);
      expect(await list(fan)).toHaveLength(1);
      expect(await records(none)).toEqual(['creator_live_in_app', 'creator_live_in_app']);
      expect(await records(fan)).toEqual(['creator_live_in_app', 'creator_live_in_app']);
      expect(rings(none)).toHaveLength(0);
      expect(rings(browser)).toHaveLength(1);
    });

    it('leaves out deleted, hidden, blocked either way, our own accounts, owners and the creator', async () => {
      const c = await creator();
      const out = await Promise.all([
        person({ deletedAt: new Date() }), person({ hiddenFromPublic: true }), person(), person(), person({ role: 'ADMIN' }),
      ]);
      const house = await person({ email: `seed.${run}@bewithme.live` }, null);
      await prisma.userBlock.createMany({ data: [{ blockerId: out[2], blockedId: c.userId }, { blockerId: c.userId, blockedId: out[3] }] });
      await goLive(c.id);
      for (const id of [...out, house, c.userId]) {
        expect(await list(id)).toEqual([]);
        expect(rings(id)).toEqual([]);
      }
    });

    it('a hidden creator reaches followers only', async () => {
      const c = await creator({ hiddenFromPublic: true });
      const [fan, guest, none] = [await person(), await person(), await person({}, null)];
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await goLive(c.id);
      expect([fan, guest, none].map((id) => rings(id).length)).toEqual([1, 0, 0]);
      expect([...(await list(guest)), ...(await list(none))]).toEqual([]);
    });
  });

  describe('who may hear about this show', () => {
    it.each(['PREMIUM', 'ELITE', 'PRIVATE'])('a %s show is told to fans and members, never to anyone else', async (streamType) => {
      const c = await creator();
      const [fan, going, member, gifted, lapsed, guest] = await Promise.all(Array.from({ length: 6 }, () => person()));
      const none = await person({}, null);
      const s = await show(c.id, { streamType, title: 'secret title' });
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await prisma.streamRsvp.create({ data: { streamId: s.id, userId: going } });
      const tier = await prisma.creatorTier.create({ data: { creatorId: c.id, name: 'SUPPORTER', priceCents: 499 } });
      for (const [userId, status] of [[member, 'ACTIVE'], [lapsed, 'CANCELED']] as const) {
        await prisma.fanSubscription.create({ data: { userId, creatorId: c.id, tierId: tier.id, status, provider: 'STRIPE' } });
      }
      await prisma.fanSubGrant.create({ data: { granterId: fan, recipientUserId: gifted, creatorId: c.id, tierName: 'SUPPORTER', months: 1, monthsRemaining: 1, currentPeriodEnd: new Date(Date.now() + HOUR) } });
      await notifyCreatorLive(c.id, 'Maya', s.title, s.id);
      expect([fan, going, member, gifted].map((id) => rings(id).length)).toEqual([1, 1, 1, 1]);
      for (const id of [lapsed, guest, none]) {
        expect(rings(id)).toEqual([]);
        expect(await list(id)).toEqual([]);
        expect(await records(id)).toEqual([]);
      }
      await prisma.fanSubGrant.deleteMany({ where: { creatorId: c.id } });
    });

    it('our own accounts with a phone hear only about people they follow', async () => {
      const c = await creator();
      const ours = [await person({ email: `x${run}@bewithme.live` }), await person({ username: `bwm.q${run}` })];
      await goLive(c.id);
      for (const id of ours) { expect(rings(id)).toEqual([]); expect(await list(id)).toEqual([]); }
      await prisma.userFollow.create({ data: { followerId: ours[0], creatorId: c.id } });
      await goLive(c.id);
      expect(ours.map((id) => rings(id).length)).toEqual([1, 0]);
    });

    it('a deleted creator reaches nobody', async () => {
      const c = await creator();
      const [fan, guest] = [await person(), await person()];
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await prisma.user.update({ where: { id: c.userId }, data: { deletedAt: new Date() } });
      await goLive(c.id);
      expect(h.ring).not.toHaveBeenCalled();
      expect([...(await list(fan)), ...(await list(guest))]).toEqual([]);
    });

    it('with over 500 phones about, people in the list are not rung through the back door', async () => {
      const c = await creator();
      const [fan, guest] = [await person(), await person()];
      await prisma.userFollow.create({ data: { followerId: fan, creatorId: c.id } });
      await prisma.pushDevice.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ userId: `ev_hidden_${i}`, platform: 'ios', pushToken: `tok_hidden_${run}_${i}` })) });
      await goLive(c.id);
      expect([fan, guest].map((id) => rings(id).length)).toEqual([1, 0]);
      expect(await list(guest)).toHaveLength(1);
      expect(await records(guest)).toEqual(['creator_live_in_app']);
    });
  });

  describe('phones that do not answer', () => {
    it('one slow phone holds up nobody, and is written down only once it answers', async () => {
      const c = await seasoned();
      const people = [];
      for (let i = 0; i < 45; i++) people.push(await person());
      let answer!: (took: boolean) => void;
      const slow = people[0];
      h.ring.mockImplementation((id) => (id === slow ? new Promise((r) => { answer = r; }) : Promise.resolve(true)));
      const all = goLive(c.id);
      await vi.waitFor(() => expect(h.ring).toHaveBeenCalledTimes(45));
      await vi.waitFor(async () => expect(await records(people[44])).toEqual(['creator_live']));
      expect(await records(slow)).toEqual(['creator_live_ringing']);
      answer(false);
      await all;
      expect(await records(slow)).toEqual(['creator_live_in_app']);
    });

    it('a ring under way counts toward the three; one a restart cut off does not', async () => {
      const guest = await person();
      const ringing = (minutesAgo: number) => prisma.notificationDelivery.createMany({
        data: ['x', 'y', 'z'].map((creatorId) => ({ userId: guest, notificationType: 'creator_live_ringing', title: 't', body: 'b', sentAt: ago(minutesAgo), data: { creatorId, streamId: creatorId, stranger: true } })),
      });
      await ringing(1);
      await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(0);
      await prisma.notificationDelivery.deleteMany({ where: { userId: guest } });
      await ringing(11);
      await goLive((await seasoned()).id);
      expect(rings(guest)).toHaveLength(1);
    });
  });

  it('Mux saying the same start several times is one alert, with a new event id or the same one', async () => {
    const c = await creator();
    const guest = await person();
    const muxStreamId = `mux_${run}_${++n}`;
    const s = await show(c.id, { muxStreamId, status: 'SCHEDULED', startedAt: null });
    const say = async (event: string, type = 'video.live_stream.active') => {
      const body = JSON.stringify({ id: `${muxStreamId}_${event}`, type, data: { id: muxStreamId } });
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
      const res = await fetch(`${base}/mux`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'mux-signature': `t=${t},v1=${v1}` }, body });
      expect(res.status).toBe(200);
    };
    await Promise.all([say('a'), say('a'), say('b'), say('c')]);
    await vi.waitFor(() => expect(rings(guest)).toHaveLength(1));
    await say('d', 'video.live_stream.idle');
    await say('e');
    await new Promise((r) => setTimeout(r, 300));
    expect(rings(guest)).toEqual([{ title: FIRST.title, body: expect.stringMatching(/ is live for the first time\. Come say hi\.$/), url: `/stream/${s.id}` }]);
    expect(await list(guest)).toHaveLength(1);
    // Said once more, 45 minutes after that drop, with no end in between: the
    // same live, still the first. Nobody is told twice.
    expect((await prisma.stream.findUnique({ where: { id: s.id } }))!.endedAt).toBeNull();
    await age(guest, 0.75 * HOUR);
    const late = await person();
    h.emits.length = 0;
    await say('f');
    await vi.waitFor(() => expect(rings(late)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 200));
    expect(rings(late)[0].title).toBe(FIRST.title);
    expect(h.emits.filter((e) => e.room === `user:${guest}`)).toEqual([]);
    // After a real break it is a new live, and the old end is kept to tell.
    await over(s.id, 45);
    const after = await person();
    await say('g');
    await vi.waitFor(() => expect(rings(after)).toHaveLength(1));
    expect(rings(after)[0].title).toMatch(/ is live now$/);
    await prisma.muxWebhookEvent.deleteMany({ where: { eventId: { startsWith: muxStreamId } } });
  });

  describe('5. new here', () => {
    const as = (userId: string | null) => ({ 'Content-Type': 'application/json', ...(userId && { Authorization: `Bearer ${jwt.sign({ userId, role: 'VIEWER' }, env.JWT_SECRET)}` }) });
    const newcomers = async (userId: string | null) => {
      const res = await fetch(`${base}/creators/new`, { headers: as(userId) });
      expect(res.status).toBe(200);
      return ((await res.json()) as any).people as { creatorId: string; username: string; avatarUrl: string | null }[];
    };
    const days = (d: number) => new Date(Date.now() - d * 24 * HOUR);
    const pic = 'https://x.test/a.jpg';

    it('lists who joined this month, pictures first, then newest, and only who may be shown', async () => {
      const reader = await creator({ avatarUrl: pic });
      const plain = await creator({ createdAt: days(1) });
      const older = await creator({ createdAt: days(9), avatarUrl: pic });
      const newer = await creator({ createdAt: days(2), avatarUrl: pic });
      const followed = await creator({ avatarUrl: pic });
      const blocks = [await creator({ avatarUrl: pic }), await creator({ avatarUrl: pic })];
      await creator({ avatarUrl: pic, createdAt: days(31) });
      await creator({ avatarUrl: pic, hiddenFromPublic: true });
      await creator({ avatarUrl: pic, deletedAt: new Date() });
      await creator({ avatarUrl: pic, username: `deleted_${run}` });
      await creator({ avatarUrl: pic, username: `bwm.t${run}` });
      await creator({ avatarUrl: pic, email: `seed.x${run}@bewithme.live` });
      await creator({ avatarUrl: pic, email: `x${run}@Example.com` });
      await creator({ avatarUrl: pic, role: 'ADMIN' });
      await person({ avatarUrl: pic }, null); // no creator profile: the follow route has nothing to follow
      await prisma.userFollow.create({ data: { followerId: reader.userId, creatorId: followed.id } });
      await prisma.userBlock.createMany({ data: [{ blockerId: reader.userId, blockedId: blocks[0].userId }, { blockerId: blocks[1].userId, blockedId: reader.userId }] });
      const people = await newcomers(reader.userId);
      expect(people.map((p) => p.creatorId)).toEqual([newer.id, older.id, plain.id]);
      expect(Object.keys(people[0]).sort()).toEqual(['avatarUrl', 'creatorId', 'displayName', 'username']);
      expect((await newcomers(null)).map((p) => p.creatorId)).toContain(followed.id);
    });

    it('a picture is not missed behind any number of newer people without one', async () => {
      const reader = await person();
      const pictured = await creator({ createdAt: days(5), avatarUrl: pic });
      const uploaded = await creator({ createdAt: days(6), avatarUrl: 'data:image/png;base64,AAAA' });
      for (let i = 0; i < 61; i++) await creator(i % 2 ? { avatarUrl: '' } : {});
      const people = await newcomers(reader);
      expect(people).toHaveLength(12);
      expect(people[0]).toMatchObject({ creatorId: pictured.id, avatarUrl: pic });
      // An upload kept in the database is a picture too, and goes out as a link.
      expect(people[1]).toMatchObject({ creatorId: uploaded.id, avatarUrl: expect.stringMatching(/^http.*\/avatar\?/) });
      expect(people.slice(2).map((p) => p.avatarUrl)).toEqual(Array(10).fill(null));
    });

    it('is empty when there is nobody, and never more than twelve', async () => {
      const reader = await person();
      expect(await newcomers(reader)).toEqual([]);
      for (let i = 0; i < 14; i++) await creator();
      expect(await newcomers(reader)).toHaveLength(12);
    });

    it('following says which way: a second "follow" does not undo it, and an old app still toggles', async () => {
      const [reader, c] = [await person(), await creator()];
      const post = async (body: object) =>
        (await fetch(`${base}/feed/follow`, { method: 'POST', headers: as(reader), body: JSON.stringify({ creatorId: c.id, ...body }) })).json();
      expect(await post({ follow: true })).toEqual({ followed: true });
      expect(await post({ follow: true })).toEqual({ followed: true });
      expect(await prisma.userFollow.count({ where: { followerId: reader } })).toBe(1);
      expect(await newcomers(reader)).toEqual([]);
      expect(await post({ follow: false })).toEqual({ followed: false });
      expect(await post({ follow: false })).toEqual({ followed: false });
      expect(await post({})).toEqual({ followed: true });
      expect(await post({})).toEqual({ followed: false });
    });
  });
});
