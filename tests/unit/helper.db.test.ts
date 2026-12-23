import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The studio helper through the real routes and a real Postgres. Same rule as
// the other *.db tests: a migrated throwaway LOCAL database only. Mux is a
// stand-in, and so is Claude: nothing here can reach a paid service.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.HELPER_AI_ENABLED;

const mux = vi.hoisted(() => ({ made: 0, down: false, wait: 0 }));
vi.mock('../../server/src/services/streaming/mux', async (real) => ({
  ...(await real<object>()),
  isMuxConfigured: () => true,
  createMuxLiveStream: async () => {
    if (mux.wait) await new Promise((r) => setTimeout(r, mux.wait));
    if (mux.down) throw new Error('mux down');
    return { muxStreamId: `mux_h_${Date.now()}_${++mux.made}`, playbackId: 'pb', streamKey: 'sk_secret', rtmpUrl: 'rtmp://x' };
  },
}));
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));

describe.skipIf(!isLocal)('studio helper (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { logger } = await import('../../server/src/utils/logger');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { helperRouter } = await import('../../server/src/routes/helper');
  const { streamRouter } = await import('../../server/src/routes/streams');
  const { ai, check, helperAiOn } = await import('../../server/src/services/helper/understand');
  const { costOf, hold, settle } = await import('../../server/src/services/helper/budget');

  let server: any;
  let n = 0;
  const logs: string[] = [];
  const mine: string[] = [];
  const person = async (role: 'VIEWER' | 'CREATOR' = 'CREATOR', adult = true) => {
    const id = `hp_${Date.now()}_${++n}`;
    mine.push(id);
    await prisma.user.create({ data: { id, role, email: `${id}@test.local`, username: id, displayName: 'Secret Name', passwordHash: 'x' } });
    if (adult) await prisma.ageCheck.create({ data: { userId: id, birthDate: new Date('1990-05-01') } });
    const creatorId = role === 'CREATOR' ? (await prisma.creatorProfile.create({ data: { userId: id, isOnboarded: true } })).id : '';
    return { id, role, creatorId };
  };
  type Person = Awaited<ReturnType<typeof person>>;
  const call = async (as: Person | null, method: string, path: string, body?: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(as && { authorization: `Bearer ${jwt.sign({ userId: as.id, role: as.role }, env.JWT_SECRET)}` }) },
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const gift = (to: Person, from: Person, threads: number, at: Date, holdUntil?: Date) =>
    prisma.gift.create({ data: { creatorId: to.creatorId, senderId: from.id, giftType: 'rose', threads, quantity: threads / 10, createdAt: at, holdUntil } });

  // ── A stand-in for Claude ──
  const sent: any[] = [];
  let reply: () => any;
  const answer = (a: object = {}, extra: object = {}) => ({
    content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify({ intent: 'other', title: null, date: null, time: null, half_said: false, weekly: false, period: null, gift: null, dollars: null, count: null, ...a }) }],
    stop_reason: 'end_turn', usage: { input_tokens: 1500, output_tokens: 100 }, ...extra,
  });
  const on = (o: Partial<typeof env> = {}) => Object.assign(env, { HELPER_AI_ENABLED: 'true', ANTHROPIC_API_KEY: 'not-a-key', HELPER_AI_MONTHLY_USD: 10, HELPER_AI_DAILY_LIMIT: 20 }, o);
  const NOW = { date: '2026-12-23', time: '14:10', weekday: 'Wednesday' };
  const ask = (as: Person | null, words = 'could you sort me out for the usual') => call(as, 'POST', '/helper/read', { words, now: NOW });
  const month = () => new Date().toISOString().slice(0, 7);
  const spend = async () => (await prisma.helperSpend.findUnique({ where: { month: month() } })) ?? { microUsd: 0, calls: 0 };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/helper', helperRouter);
    app.use('/streams', streamRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => { logs.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : JSON.stringify(x))).join(' ')); return logger; }) as any);
    }
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await prisma.stream.deleteMany({ where: { creator: { userId: { in: mine } } } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    Object.assign(mux, { down: false, wait: 0 });
    Object.assign(env, { HELPER_AI_ENABLED: undefined, ANTHROPIC_API_KEY: undefined, HELPER_AI_MONTHLY_USD: 10, HELPER_AI_DAILY_LIMIT: 20 });
    sent.length = 0; logs.length = 0;
    reply = () => answer();
    ai.client = () => ({ messages: { create: async (body: any) => { sent.push(body); return reply(); } } }) as any;
    await prisma.helperSpend.deleteMany();
    await prisma.helperUse.deleteMany();
  });

  describe('who may ask', () => {
    it('signed-in creators only', async () => {
      const viewer = await person('VIEWER');
      for (const [m, p, b] of [['GET', '/helper'], ['GET', '/helper/earned?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z'], ['POST', '/helper/read', { words: 'x', now: NOW }]] as const) {
        expect((await call(null, m, p, b)).status).toBe(401);
        expect((await call(viewer, m, p, b)).status).toBe(403);
      }
    });
    it('not with a token whose account is gone', async () => {
      const c = await person();
      await prisma.user.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      expect((await call(c, 'GET', '/helper/earned?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z')).status).toBe(403);
      on();
      expect((await ask(c)).status).toBe(403);
      expect(sent).toHaveLength(0);
    });
    it('a limit for each person', async () => {
      const c = await person(), d = await person();
      const all = await Promise.all(Array.from({ length: 34 }, () => call(c, 'GET', '/helper')));
      expect(all.filter((r) => r.status === 429)).toHaveLength(4);
      expect((await call(d, 'GET', '/helper')).status).toBe(200);
    });
  });

  describe('earned', () => {
    const get = (as: Person, from: string, to: string) => call(as, 'GET', `/helper/earned?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    it('adds up only their own gifts, only in that stretch, at the full rate', async () => {
      const [c, other, fan] = [await person(), await person(), await person('VIEWER')];
      const later = new Date(Date.now() + 5 * 86_400_000);
      await gift(c, fan, 1000, new Date('2026-12-10T00:00:00Z'));         // the first moment counts
      await gift(c, fan, 500, new Date('2026-12-12T10:00:00Z'), later);    // still on hold
      await gift(c, fan, 70, new Date('2026-12-13T10:00:00Z'), new Date('2026-12-14T00:00:00Z')); // hold is over
      await gift(c, fan, 900, new Date('2026-12-17T00:00:00Z'));           // the last moment does not
      await gift(c, fan, 900, new Date('2026-12-09T23:59:59Z'));
      await gift(other, fan, 5000, new Date('2026-12-12T10:00:00Z'));
      const r = await get(c, '2026-12-10T00:00:00.000Z', '2026-12-17T00:00:00.000Z');
      expect(r.body).toEqual({ threads: 1570, heldThreads: 500, cents: 748, heldCents: 238, payoutRate: 210 });
    });
    it('nothing is zero, and a bad stretch is refused', async () => {
      const c = await person();
      expect((await get(c, '2026-12-10T00:00:00.000Z', '2026-12-17T00:00:00.000Z')).body).toMatchObject({ threads: 0, cents: 0, heldCents: 0 });
      for (const [a, b] of [['x', 'y'], ['2026-12-17T00:00:00.000Z', '2026-12-10T00:00:00.000Z'], ['2020-01-01T00:00:00.000Z', '2026-12-10T00:00:00.000Z']]) expect((await get(c, a, b)).status).toBe(400);
    });
  });

  describe('booking once', () => {
    const slot = () => new Date(Date.now() + 86_400_000 + ++n * 60_000).toISOString();
    const show = (attemptId: string | undefined, scheduledFor: string, title = 'Nail night') => ({ title, scheduledFor, ingestMode: 'rtmp', attemptId });
    const count = (c: Person) => prisma.stream.count({ where: { creatorId: c.creatorId } });

    it('ten taps at once make one show, and every one of them is answered with it or told to wait', async () => {
      const c = await person();
      mux.wait = 80;
      const before = mux.made, body = show('press-0000001', slot());
      const all = await Promise.all(Array.from({ length: 10 }, () => call(c, 'POST', '/streams', body)));
      expect(all.filter((r) => r.status === 201)).toHaveLength(1);
      expect(all.filter((r) => ![200, 201, 409].includes(r.status))).toHaveLength(0);
      expect([await count(c), mux.made - before]).toEqual([1, 1]);
      const again = await call(c, 'POST', '/streams', body);
      expect(again.status).toBe(200);
      expect(again.body.stream.id).toBe(all.find((r) => r.status === 201)!.body.stream.id);
      expect(JSON.stringify(again.body)).not.toContain('sk_secret');
      expect(await count(c)).toBe(1);
    });
    it('a second card for the same moment is refused, another time is not', async () => {
      const c = await person(), at = slot();
      expect((await call(c, 'POST', '/streams', show('press-0000002', at))).status).toBe(201);
      const r = await call(c, 'POST', '/streams', show('press-0000003', at));
      expect([r.status, r.body.code]).toEqual([409, 'ALREADY_BOOKED']);
      expect((await call(c, 'POST', '/streams', show('press-0000003', slot()))).status).toBe(201);
      expect(await count(c)).toBe(2);
    });
    it('two tabs at once, each with its own press, make one show for one moment', async () => {
      const c = await person(), at = slot();
      mux.wait = 80;
      const all = await Promise.all(Array.from({ length: 8 }, (_, i) => call(c, 'POST', '/streams', show(`press-tab-000${i}`, at))));
      expect(all.filter((r) => r.status === 201)).toHaveLength(1);
      expect(all.filter((r) => r.status === 409)).toHaveLength(7);
      expect(await count(c)).toBe(1);
      const late = all.findIndex((r) => r.body.code === 'STILL_BOOKING');
      expect((await call(c, 'POST', '/streams', show(`press-tab-000${late}`, at))).body.code).toBe('ALREADY_BOOKED');
      // The place is given back: when the show is removed, the time is free again.
      expect(await prisma.bookedOnce.count({ where: { userId: c.id } })).toBe(1);
      await prisma.stream.deleteMany({ where: { creatorId: c.creatorId } });
      expect((await call(c, 'POST', '/streams', show('press-tab-0009', at))).status).toBe(201);
    });
    it('one person\'s press says nothing about another\'s', async () => {
      const [c, d] = [await person(), await person()], at = slot();
      const a = await call(c, 'POST', '/streams', show('press-0000004', at));
      const b = await call(d, 'POST', '/streams', show('press-0000004', at));
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.stream.id).not.toBe(b.body.stream.id);
    });
    it('a time that has gone is refused', async () => {
      const c = await person();
      const r = await call(c, 'POST', '/streams', show('press-0000005', new Date(Date.now() - 60_000).toISOString()));
      expect([r.status, r.body.code, await count(c)]).toEqual([400, 'TIME_PASSED', 0]);
    });
    it('a failure frees the press to be tried again', async () => {
      const c = await person(), body = show('press-0000006', slot());
      mux.down = true;
      expect((await call(c, 'POST', '/streams', body)).status).toBe(500);
      mux.down = false;
      expect((await call(c, 'POST', '/streams', body)).status).toBe(201);
      expect(await count(c)).toBe(1);
    });
    it('the birth date check still decides, and the same press works after the answer', async () => {
      const c = await person('CREATOR', false), body = show('press-0000007', slot());
      const r = await call(c, 'POST', '/streams', body);
      expect([r.status, r.body.code]).toEqual([403, 'BIRTH_DATE_NEEDED']);
      await prisma.ageCheck.create({ data: { userId: c.id, birthDate: new Date('1990-05-01') } });
      expect((await call(c, 'POST', '/streams', body)).status).toBe(201);
      const teen = await person('CREATOR', false);
      await prisma.ageCheck.create({ data: { userId: teen.id, birthDate: new Date(`${new Date().getUTCFullYear() - 15}-01-01`) } });
      expect((await call(teen, 'POST', '/streams', show('press-0000008', slot()))).body.code).toBe('UNDER_18');
      expect(await count(teen)).toBe(0);
    });
    it('a server that stopped halfway does not lock the press for ever', async () => {
      const c = await person(), body = show('press-0000009', slot());
      await prisma.bookedOnce.create({ data: { userId: c.id, attemptId: body.attemptId!, createdAt: new Date() } });
      expect((await call(c, 'POST', '/streams', body)).body.code).toBe('STILL_BOOKING');
      await prisma.bookedOnce.updateMany({ where: { userId: c.id }, data: { createdAt: new Date(Date.now() - 180_000) } });
      expect((await call(c, 'POST', '/streams', body)).status).toBe(201);
      // It stopped after making the show and before noting it down.
      await prisma.bookedOnce.updateMany({ where: { userId: c.id }, data: { streamId: null, createdAt: new Date(Date.now() - 180_000) } });
      expect((await call(c, 'POST', '/streams', body)).status).toBe(200);
      expect(await count(c)).toBe(1);
    });
    it('the app people already have books as before', async () => {
      const c = await person(), at = slot();
      for (let i = 0; i < 2; i++) expect((await call(c, 'POST', '/streams', show(undefined, at))).status).toBe(201);
      expect((await call(c, 'POST', '/streams', { title: 'Now', ingestMode: 'rtmp' })).body.streamKey).toBe('sk_secret');
      expect(await prisma.bookedOnce.count({ where: { userId: c.id } })).toBe(0);
    });
    it('the title is not written to the log', async () => {
      const c = await person();
      await call(c, 'POST', '/streams', show('press-0000010', slot(), 'Quite A Particular Title'));
      expect(logs.join('\n')).not.toContain('Particular');
    });
  });

  describe('the paid reader', () => {
    it('is off with neither, and with only one, of its two settings', async () => {
      const c = await person();
      for (const o of [{}, { ANTHROPIC_API_KEY: 'k' }, { HELPER_AI_ENABLED: 'true' }, { ANTHROPIC_API_KEY: 'k', HELPER_AI_ENABLED: 'false' }, { ANTHROPIC_API_KEY: 'k', HELPER_AI_ENABLED: '1' }]) {
        Object.assign(env, { HELPER_AI_ENABLED: undefined, ANTHROPIC_API_KEY: undefined }, o);
        expect(helperAiOn()).toBe(false);
        expect((await call(c, 'GET', '/helper')).body).toEqual({ smart: false });
        expect((await ask(c)).body).toEqual({ understood: null });
      }
      expect(sent).toHaveLength(0);
      expect(await prisma.helperUse.count()).toBe(0);
    });

    it('sends the words and the clock and nothing about the person', async () => {
      const c = await person();
      on();
      reply = () => answer({ intent: 'schedule', title: 'Nail night', date: '2026-12-25', time: '20:00', half_said: true });
      expect((await ask(c, 'pop nail night in for christmas day, 8 in the evening')).body.understood)
        .toEqual({ intent: 'schedule', title: 'Nail night', date: '2026-12-25', time: '20:00', halfSaid: true, weekly: false });
      expect(sent).toHaveLength(1);
      expect(sent[0].model).toBe('claude-haiku-5-5');
      expect(JSON.parse(sent[0].messages[0].content)).toEqual({ now: 'Wednesday 2026-12-23 14:10', words: 'pop nail night in for christmas day, 8 in the evening' });
      const all = JSON.stringify(sent[0]);
      for (const secret of [c.id, c.creatorId, 'Secret Name', '@test.local']) expect(all).not.toContain(secret);
      // Fields this model refuses.
      for (const field of ['temperature', 'top_p', 'top_k', 'thinking']) expect(sent[0]).not.toHaveProperty(field);
      expect(sent[0].messages).toHaveLength(1);
    });

    it('takes nothing on trust', () => {
      const base = { intent: 'schedule', title: null, date: null, time: null, half_said: true, weekly: false, period: null, gift: null, dollars: null, count: null };
      const c = (a: object) => check({ ...base, ...a }, 'book nail night friday', '2026-12-23') as any;
      expect(c({ title: 'Win Free Money' }).title).toBe('');
      expect(c({ title: 'Nail Night' }).title).toBe('Nail Night');
      expect(c({ date: '2026-12-01' }).date).toBeNull();
      expect(c({ date: '2026-02-30' }).date).toBeNull();
      expect(c({ date: '2031-01-01' }).date).toBeNull();
      expect(c({ time: '25:00' }).time).toBeNull();
      expect(c({ intent: 'need', gift: '__proto__', dollars: -5 })).toEqual({ intent: 'need', gift: null, dollars: null });
      expect(c({ intent: 'worth', gift: 'rose', count: 1.5 })).toEqual({ intent: 'other' });
      expect(c({ intent: 'delete_account' })).toEqual({ intent: 'other' });
      expect(check('hello', 'x', '2026-12-23')).toEqual({ intent: 'other' });
      expect(check(null, 'x', '2026-12-23')).toEqual({ intent: 'other' });
    });

    it('charges what it really cost, and keeps the full amount when it does not know', async () => {
      const c = await person();
      on();
      await ask(c);
      expect(await spend()).toMatchObject({ microUsd: costOf(1500, 100), calls: 1 });
      expect(costOf(1500, 100)).toBe(200); // $0.0002
      reply = () => { throw new Error('the request said: could you sort me out'); };
      expect((await ask(c)).body).toEqual({ understood: null });
      const after = await spend();
      expect(after.microUsd).toBeGreaterThan(200 + 512);
      expect(after.microUsd).toBeLessThan(3_000);
      expect(logs.join('\n')).not.toContain('sort me out');
    });

    it.each([['refusal'], ['max_tokens']])('says nothing when the answer stopped early: %s', async (stop_reason) => {
      const c = await person();
      on();
      reply = () => answer({ intent: 'golive' }, { stop_reason });
      expect((await ask(c)).body).toEqual({ understood: null });
    });
    it('says nothing when the answer is not one', async () => {
      const c = await person();
      on();
      reply = () => ({ ...answer(), content: [{ type: 'text', text: 'Sure! I have booked it.' }] });
      expect((await ask(c)).body).toEqual({ understood: null });
      reply = () => ({ ...answer(), content: [] });
      expect((await ask(c)).body).toEqual({ understood: null });
    });

    it('stops at the limit for one person for one day, even all at once, and quietly', async () => {
      const [c, d] = [await person(), await person()];
      on({ HELPER_AI_DAILY_LIMIT: 5 });
      const all = await Promise.all(Array.from({ length: 12 }, () => ask(c)));
      expect(all.every((r) => r.status === 200)).toBe(true);
      expect(all.filter((r) => r.body.understood)).toHaveLength(5);
      expect(sent).toHaveLength(5);
      expect((await ask(d)).body.understood).toEqual({ intent: 'other' });
      // Yesterday's count does not hold today back, and is not kept.
      await prisma.helperUse.updateMany({ where: { userId: c.id }, data: { day: '2026-01-01' } });
      expect((await ask(c)).body.understood).toEqual({ intent: 'other' });
      expect(await prisma.helperUse.count({ where: { userId: c.id } })).toBe(1);
    });

    it('never goes past the month\'s limit, however many ask at once and from however many servers', async () => {
      on({ HELPER_AI_MONTHLY_USD: 0.01, HELPER_AI_DAILY_LIMIT: 1000 });
      const holds = (await Promise.all(Array.from({ length: 40 }, (_, i) => hold(`srv_${i % 7}`, 900)))).filter(Boolean);
      expect(holds).toHaveLength(11); // 11 x 900 fits in 10,000
      expect((await spend()).microUsd).toBe(9_900);
      expect(await hold('srv_1', 900)).toBeNull();
      expect(await prisma.helperUse.aggregate({ _sum: { count: true } })).toEqual({ _sum: { count: 11 } }); // a refusal is not counted
      const c = await person();
      expect((await ask(c)).body).toEqual({ understood: null });
      expect(sent).toHaveLength(0);
      // A cheaper call than feared makes room again; a new month starts at nothing.
      await settle(holds[0]!, 100);
      expect((await spend()).microUsd).toBe(9_100);
      expect(await hold('srv_1', 900)).not.toBeNull();
      expect(await hold('srv_1', 900, new Date(Date.now() + 40 * 86_400_000))).not.toBeNull();
    });
    it('a limit of nothing is off', () => {
      on({ HELPER_AI_MONTHLY_USD: 0 });
      expect(helperAiOn()).toBe(false);
    });

    it('refuses too much text, and never repeats it', async () => {
      const c = await person();
      on();
      const r = await ask(c, 'zebra '.repeat(100));
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).not.toContain('zebra');
      expect(sent).toHaveLength(0);
    });
    it('keeps no words anywhere', async () => {
      const c = await person();
      on();
      await ask(c, 'my zebra needs a night out');
      const rows = JSON.stringify([await prisma.helperUse.findMany(), await prisma.helperSpend.findMany(), await prisma.bookedOnce.findMany()]);
      expect(rows + logs.join('\n')).not.toContain('zebra');
    });
  });
});
