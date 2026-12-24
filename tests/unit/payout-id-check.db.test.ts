import type { AddressInfo } from 'net';
import { createRequire } from 'module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeStripe } from '../helpers/fakeStripeIdentity';

// The ID check before a payout, through the real routes, the real webhook with
// real signatures, the real Stripe package and a real Postgres. Same rule as
// the other *.db tests: a migrated throwaway LOCAL database only. Stripe itself
// is a stand-in on this machine.
const url = process.env.PAYMENTS_TEST_DATABASE_URL;
const isLocal = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url);
if (isLocal) process.env.DATABASE_URL = url;
Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test' });

const out = vi.hoisted(() => ({ stripe: null as any, alerts: [] as any[] }));
vi.mock('../../server/node_modules/stripe/esm/stripe.esm.node.js', async (real) => {
  const { startFakeStripe } = await import('../helpers/fakeStripeIdentity');
  const Real = ((await real()) as any).default;
  out.stripe = await startFakeStripe();
  return { default: function (key: string, config: object) { return new Real(key, { ...config, host: '127.0.0.1', port: out.stripe.port, protocol: 'http' }); } };
});
vi.mock('../../server/src/index', () => ({ io: { to: () => ({ emit: () => {} }) } }));
vi.mock('../../server/src/services/email', () => ({ sendModerationAlert: async () => {}, sendOwnerEmail: async () => {} }));
vi.mock('../../server/src/services/ownerAlerts', () => ({ alertOwners: async (a: unknown) => { out.alerts.push(a); } }));

describe.skipIf(!isLocal)('ID check before a payout (database)', async () => {
  if (!isLocal) return;
  const load = createRequire(new URL('../../server/package.json', import.meta.url));
  const express = load('express');
  const jwt = load('jsonwebtoken');
  const RealStripe = load('stripe');
  const { env } = await import('../../server/src/config/env');
  const { prisma } = await import('../../server/src/utils/prisma');
  const { logger } = await import('../../server/src/utils/logger');
  const { errorHandler } = await import('../../server/src/middleware/error');
  const { threadRouter } = await import('../../server/src/routes/threads');
  const { adminRouter } = await import('../../server/src/routes/admin');
  const { userRouter } = await import('../../server/src/routes/users');
  const { moderationRouter } = await import('../../server/src/routes/moderation');
  const { eraseIdChecksOfDeleted } = await import('../../server/src/services/payoutIdCheck');
  const stripe = out.stripe as FakeStripe;

  let server: any;
  let base = '';
  let n = 0;
  const logs: string[] = [];
  const spoken: string[] = [];
  const month = new Date().toISOString().slice(0, 7);

  const newUser = (role = 'VIEWER') => {
    const id = `ic${++n}_${Date.now()}`;
    return prisma.user.create({ data: { id, role: role as any, email: `${id}@test.local`, username: id, displayName: `Name ${id}`, passwordHash: 'x' } });
  };
  const newCreator = async (threadBalance = 4200) => {
    const user = await newUser('CREATOR');
    return { user, id: (await prisma.creatorProfile.create({ data: { userId: user.id, threadBalance, isOnboarded: true } })).id };
  };
  type Creator = Awaited<ReturnType<typeof newCreator>>;
  const call = async (as: { id: string; role: string }, method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${jwt.sign({ userId: as.id, role: as.role }, env.JWT_SECRET)}`, 'Content-Type': 'application/json' },
    });
    const text = await res.text();
    spoken.push(text);
    return { status: res.status, body: JSON.parse(text) as any };
  };
  const ask = (c: Creator) => call(c.user, 'POST', '/threads/request-payout', { method: 'wise', handle: 'me@test.local' });
  const start = (c: Creator) => call(c.user, 'POST', '/threads/payout-check/start');
  const refresh = async (c: Creator) => (await call(c.user, 'POST', '/threads/payout-check/refresh')).body.idCheck;
  const payouts = async (c: Creator) => (await call(c.user, 'GET', '/threads/payouts')).body;
  const row = (c: Creator) => prisma.payoutIdCheck.findUniqueOrThrow({ where: { creatorId: c.id } });
  const sessionOf = async (c: Creator) => (await row(c)).sessionId!;
  const balance = async (c: Creator) => (await prisma.creatorProfile.findUniqueOrThrow({ where: { id: c.id } })).threadBalance;
  const people = async () => (await prisma.payoutIdMonth.findUnique({ where: { month } }))?.people ?? 0;
  const calls = (method: string, end: RegExp) => stripe.calls.filter((c) => c.method === method && end.test(c.path));
  const creates = () => calls('POST', /verification_sessions$/);

  /** A real signed webhook body. `about` is the session as it looked when Stripe wrote the event, possibly long ago. */
  const event = async (kind: string, sessionId: string, about: object = {}, id = `evt_${Date.now()}_${++n}`, secret = 'whsec_test') => {
    const payload = JSON.stringify({
      id, object: 'event', type: `identity.verification_session.${kind}`, livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: { id: sessionId, object: 'identity.verification_session', status: kind, ...about } },
    });
    const signature = new RealStripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret });
    const res = await fetch(`${base}/threads/webhook`, { method: 'POST', body: payload, headers: { 'content-type': 'application/json', 'stripe-signature': signature } });
    return res.status;
  };
  const passes = async (c: Creator, dob?: { year: number; month: number; day: number }) => {
    await start(c);
    const id = await sessionOf(c);
    stripe.finish(id, { dob });
    expect(await event('verified', id)).toBe(200);
    return id;
  };
  const failsOnce = async (c: Creator, code = 'document_unverified_other') => {
    const r = await start(c);
    expect(r.body.url).toBeTruthy();
    stripe.finish(await sessionOf(c), { code });
    return refresh(c);
  };

  beforeAll(async () => {
    const app = express();
    app.use('/threads/webhook', express.raw({ type: 'application/json' }), threadRouter);
    app.use(express.json());
    app.use('/threads', threadRouter);
    app.use('/admin', adminRouter);
    app.use('/users', userRouter);
    app.use('/moderation', moderationRouter);
    app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => { logs.push(a.map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join(' ')); return logger; }) as any);
    }
  });
  afterAll(async () => {
    server.close();
    await stripe.stop();
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    Object.assign(env, { PAYOUT_ID_CHECK_ENABLED: 'true', PAYOUT_ID_CHECK_MONTHLY_MAX: 1000, PAYOUT_ID_CHECK_MAX_TRIES: 3, STRIPE_IDENTITY_KEY: undefined, STRIPE_SECRET_KEY: 'sk_test_x' });
    Object.assign(stripe.control, { down: false, refuseCreate: false, badIdentityKey: false, slowMs: 0 });
    stripe.calls.length = 0;
    out.alerts.length = 0;
    await prisma.payoutIdMonth.deleteMany();
  });

  describe('switched off', () => {
    it.each([['not set', undefined, 'sk_test_x'], ['any other word', 'yes', 'sk_test_x'], ['no Stripe key', 'true', undefined]])('%s: nothing changes and Stripe is never asked', async (_, enabled, key) => {
      Object.assign(env, { PAYOUT_ID_CHECK_ENABLED: enabled, STRIPE_SECRET_KEY: key });
      const c = await newCreator();
      expect((await call(c.user, 'GET', '/threads/payout-check')).body).toEqual({ on: false });
      expect(await payouts(c)).not.toHaveProperty('idCheck');
      expect((await start(c)).body.error.code).toBe('ID_CHECK_OFF');
      expect((await call(c.user, 'POST', '/threads/payout-check/refresh')).body).toEqual({ idCheck: null });
      expect((await ask(c)).body).toEqual({ success: true, status: 'PENDING', payoutUsd: '20.00', threadsDeducted: 4200 });
      const admin = await newUser('ADMIN');
      const list = (await call(admin, 'GET', '/admin/payouts')).body;
      expect(list).not.toHaveProperty('idCheckOn');
      const mine = list.requests.find((r: any) => r.creatorId === c.id);
      expect(mine).not.toHaveProperty('idCheck');
      expect((await call(admin, 'POST', `/admin/payouts/${mine.id}/paid`, {})).status).toBe(200);
      expect((await call(c.user, 'DELETE', '/users/me', { confirm: 'DELETE' })).status).toBe(200);
      expect(stripe.calls).toHaveLength(0);
      expect(await prisma.payoutIdCheck.count({ where: { creatorId: c.id } })).toBe(0);
    });
  });

  it('refuses the payout until the check passes, then lets the same request through and never asks again', async () => {
    const c = await newCreator();
    const no = await ask(c);
    expect(no.status).toBe(403);
    expect(no.body.error).toMatchObject({ code: 'ID_CHECK_NEEDED', message: expect.stringContaining('We check your ID once') });
    expect([await balance(c), await prisma.payoutRequest.count({ where: { creatorId: c.id } })]).toEqual([4200, 0]);
    expect(stripe.calls).toHaveLength(0);

    const { body } = await start(c);
    expect(body.url).toMatch(/^https:\/\/verify\.stripe\.com\//);
    expect(body.idCheck).toEqual({ state: 'open', reason: null, triesLeft: 3 });
    const id = await sessionOf(c);
    expect(stripe.sessions.get(id)).toMatchObject({
      type: 'document', client_reference_id: c.id, metadata: { kind: 'payout_id_check' }, return_url: `${env.CLIENT_URL}/payment/id-check`,
      options: { document: { require_live_capture: true, require_matching_selfie: true } },
    });
    expect(creates()[0].idempotencyKey).toBe(`payout_id_${c.id}_0`);

    stripe.submit(id);
    expect(await event('processing', id)).toBe(200);
    expect((await payouts(c)).idCheck.state).toBe('processing');
    expect((await ask(c)).body.error.message).toContain('still checking');
    expect((await start(c)).body.url).toBeUndefined();

    stripe.finish(id);
    expect(await event('verified', id)).toBe(200);
    expect((await payouts(c)).idCheck.state).toBe('passed');
    expect((await ask(c)).status).toBe(200);
    expect(await balance(c)).toBe(0);
    expect(await row(c)).toMatchObject({ state: 'verified', attempts: 1, ageRead: false, checkedAt: expect.any(Date) });

    await prisma.payoutRequest.updateMany({ where: { creatorId: c.id }, data: { status: 'PAID' } });
    await prisma.creatorProfile.update({ where: { id: c.id }, data: { threadBalance: 4200 } });
    const before = stripe.calls.length;
    expect((await ask(c)).status).toBe(200);
    expect(stripe.calls).toHaveLength(before);
  });

  it('only starts when a payout would otherwise go through', async () => {
    const poor = await newCreator(2000);
    expect((await start(poor)).body.error.message).toContain('Minimum payout');
    expect((await ask(poor)).body.error.message).toContain('Minimum payout');
    const waiting = await newCreator();
    await prisma.payoutRequest.create({ data: { creatorId: waiting.id, amountCents: 1000, threads: 2100, method: 'wise', handle: 'x' } });
    expect((await start(waiting)).status).toBe(409);
    expect((await start({ user: await newUser(), id: '' })).status).toBe(403);
    expect(stripe.calls).toHaveLength(0);
  });

  it('reuses the session with a fresh link, and going back halfway costs no try', async () => {
    const c = await newCreator();
    const first = (await start(c)).body.url;
    stripe.leave(await sessionOf(c), 'abandoned');
    expect((await refresh(c)).state).toBe('open');
    const second = await start(c);
    expect(second.body.url).not.toBe(first);
    stripe.leave(await sessionOf(c), 'consent_declined');
    expect(await refresh(c)).toEqual({ state: 'failed', reason: 'consent_declined', triesLeft: 3 });
    await start(c);
    expect(creates()).toHaveLength(1);
    expect(await row(c)).toMatchObject({ attempts: 1, attemptOpen: true });
  });

  it('counts each result once, stops at the last try and closes the session', async () => {
    const c = await newCreator();
    expect(await failsOnce(c, 'document_expired')).toEqual({ state: 'failed', reason: 'document_expired', triesLeft: 2 });
    expect(await refresh(c)).toMatchObject({ triesLeft: 2 });
    expect(await failsOnce(c, 'selfie_face_mismatch')).toMatchObject({ triesLeft: 1 });
    expect(await failsOnce(c)).toMatchObject({ state: 'no_tries', triesLeft: 0 });
    expect(stripe.sessions.get(await sessionOf(c)).status).toBe('canceled');
    expect((await start(c)).body).toEqual({ idCheck: { state: 'no_tries', reason: 'document_unverified_other', triesLeft: 0 } });
    expect((await ask(c)).body.error.message).toMatch(/may not be your fault.*support@bewithme\.live|support@bewithme\.live/);
    expect(await people()).toBe(1);

    // The owner allows one more: a new session, and the closed one is erased.
    const old = await sessionOf(c);
    env.PAYOUT_ID_CHECK_MAX_TRIES = 4;
    expect((await start(c)).body.url).toBeTruthy();
    expect(await sessionOf(c)).not.toBe(old);
    expect(stripe.sessions.get(old).redaction).toBeTruthy();
    expect(creates().map((x) => x.idempotencyKey)).toEqual([`payout_id_${c.id}_0`, `payout_id_${c.id}_1`]);
  });

  it('does not mistake the last failure for the result of a new try', async () => {
    const c = await newCreator();
    await failsOnce(c, 'document_expired');
    expect((await start(c)).body.idCheck).toEqual({ state: 'open', reason: null, triesLeft: 2 });
    expect(await refresh(c)).toEqual({ state: 'open', reason: null, triesLeft: 2 });
    stripe.leave(await sessionOf(c), 'consent_declined');
    expect(await refresh(c)).toEqual({ state: 'failed', reason: 'consent_declined', triesLeft: 2 });
    stripe.finish(await sessionOf(c), { code: 'document_expired' });
    expect(await refresh(c)).toEqual({ state: 'failed', reason: 'document_expired', triesLeft: 1 });
  });

  it('counts a result that came from an old link', async () => {
    const c = await newCreator();
    await start(c);
    const id = await sessionOf(c);
    for (const triesLeft of [2, 1, 0]) {
      stripe.finish(id, { code: 'document_unverified_other' });
      expect(await event('requires_input', id)).toBe(200);
      expect((await payouts(c)).idCheck.triesLeft).toBe(triesLeft);
    }
    expect(stripe.sessions.get(id).status).toBe('canceled');
  });

  it('gives many taps at once one session, one try and one place in the month', async () => {
    const c = await newCreator();
    stripe.control.slowMs = 30;
    const all = await Promise.all(Array.from({ length: 8 }, () => start(c)));
    expect(all.every((r) => r.status === 200 && r.body.url)).toBe(true);
    expect(stripe.sessions.size && [...stripe.sessions.values()].filter((s) => s.client_reference_id === c.id)).toHaveLength(1);
    expect(await row(c)).toMatchObject({ attempts: 1, attemptOpen: true });
    expect(await people()).toBe(1);
  });

  it('never sends more people than the month allows, however many tap at once', async () => {
    env.PAYOUT_ID_CHECK_MONTHLY_MAX = 3;
    const crowd = await Promise.all(Array.from({ length: 10 }, () => newCreator()));
    const all = await Promise.all(crowd.map(start));
    expect(all.filter((r) => r.body.url)).toHaveLength(3);
    expect(creates()).toHaveLength(3);
    expect(await people()).toBe(3);
    const out = crowd[all.findIndex((r) => !r.body.url)];
    const inside = crowd[all.findIndex((r) => r.body.url)];
    expect(all.find((r) => !r.body.url)!.body.idCheck).toEqual({ state: 'full', reason: null, triesLeft: 3 });
    expect((await ask(out)).body.error.message).toContain("It's not about you");
    expect((await start(inside)).body.url).toBeTruthy(); // already counted this month
    // A new month, and someone who started in the last one is counted again.
    await prisma.payoutIdMonth.deleteMany();
    await prisma.payoutIdCheck.update({ where: { creatorId: inside.id }, data: { month: '2020-01' } });
    await start(inside);
    expect(await people()).toBe(1);
  });

  describe('webhook', () => {
    it('refuses a wrong signature and ignores sessions it does not know', async () => {
      expect(await event('verified', 'vs_someone_elses')).toBe(200);
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.finish(id);
      expect(await event('verified', id, {}, undefined, 'whsec_wrong')).toBe(400);
      expect((await row(c)).state).toBe('requires_input');
    });

    it('believes Stripe now, not what the event says or its order', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      expect(await event('verified', id)).toBe(200); // the body claims it, the session does not
      expect((await row(c)).state).toBe('requires_input');
      stripe.finish(id);
      const eventId = `evt_twice_${Date.now()}`;
      expect(await event('requires_input', id, { last_error: { code: 'document_expired' } }, eventId)).toBe(200);
      expect((await row(c)).state).toBe('verified');
      expect(await event('requires_input', id, {}, eventId)).toBe(200);
      for (const late of ['processing', 'canceled', 'requires_input', 'redacted']) expect(await event(late, id)).toBe(200);
      expect(await row(c)).toMatchObject({ state: 'verified', attempts: 1 });
      const log = await prisma.webhookEventLog.findUniqueOrThrow({ where: { id: eventId } });
      expect(log).toMatchObject({ eventType: 'identity.verification_session.requires_input', outcome: 'processed' });
    });

    it('asks Stripe to send it again when Stripe could not be read', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.finish(id);
      stripe.control.down = true;
      const eventId = `evt_retry_${Date.now()}`;
      expect(await event('verified', id, {}, eventId)).toBe(500);
      expect((await refresh(c)).state).toBe('open'); // the page still shows what we know
      stripe.control.down = false;
      expect(await event('verified', id, {}, eventId)).toBe(200);
      expect((await row(c)).state).toBe('verified');
    });

    it('is not needed: coming back to the page finds the result', async () => {
      const c = await newCreator();
      await start(c);
      stripe.finish(await sessionOf(c));
      expect((await refresh(c)).state).toBe('passed');
      expect((await ask(c)).status).toBe(200);
    });

    it('lets many answers at once end in the same place', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.finish(id, { code: 'under_supported_age' });
      const all = await Promise.all([...Array.from({ length: 5 }, () => event('requires_input', id)), refresh(c), refresh(c)]);
      expect(all.slice(0, 5).every((s) => s === 200)).toBe(true);
      expect(await row(c)).toMatchObject({ state: 'refused', attempts: 1 });
      expect(out.alerts).toHaveLength(1);
    });

    it('starts over when the session was canceled or erased at Stripe', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.sessions.get(id).status = 'canceled';
      await event('canceled', id);
      expect(await row(c)).toMatchObject({ state: 'canceled' });
      expect((await start(c)).body.url).toBeTruthy();
      const next = await sessionOf(c);
      expect(next).not.toBe(id);
      // Passed, but erased before we saw it: nothing is left to read an age from.
      stripe.finish(next);
      stripe.sessions.get(next).redaction = { status: 'redacted' };
      await event('redacted', next);
      expect(await row(c)).toMatchObject({ state: 'canceled' });
      expect((await start(c)).body.url).toBeTruthy();
      stripe.sessions.delete(await sessionOf(c)); // for example a session made with other keys
      expect((await start(c)).body.url).toBeTruthy();
      expect(await row(c)).toMatchObject({ attempts: 2, sessionNo: 3 });
    });
  });

  describe('age', () => {
    const years = (back: number, days = 0) => {
      const d = new Date(Date.now() + days * 86_400_000);
      return { year: d.getUTCFullYear() - back, month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    };

    it('refuses someone whose ID says under 18, tells the owner once and leaves the account alone', async () => {
      env.STRIPE_IDENTITY_KEY = 'rk_test_x';
      const c = await newCreator();
      const dob = years(18, 3); // eighteen in three days
      const id = await passes(c, dob);
      expect(await row(c)).toMatchObject({ state: 'refused', reason: 'under_18', ageRead: true });
      expect(stripe.calls.filter((x) => x.key.startsWith('rk_')).every((x) => x.method === 'GET')).toBe(true);
      const no = await ask(c);
      expect(no.body.error).toMatchObject({ code: 'ID_CHECK_NEEDED', message: expect.stringContaining('18 or over') });
      expect((await start(c)).body.url).toBeUndefined();
      expect(await event('verified', id)).toBe(200);
      expect(out.alerts).toHaveLength(1);
      expect(out.alerts[0]).toMatchObject({ type: 'owner_age', aboutUserId: c.user.id });
      expect(await prisma.user.findUniqueOrThrow({ where: { id: c.user.id } })).toMatchObject({ role: 'CREATOR', deletedAt: null });
      expect([await balance(c), await prisma.ageCheck.count({ where: { userId: c.user.id } })]).toEqual([4200, 0]);
    });

    it('lets an adult through and keeps only that', async () => {
      env.STRIPE_IDENTITY_KEY = 'rk_test_x';
      const c = await newCreator();
      await passes(c, years(18, -3));
      expect(await row(c)).toMatchObject({ state: 'verified', ageRead: true });
      expect((await ask(c)).status).toBe(200);
    });

    it("relies on Stripe's own rule, and says so, without the key or when it may not read", async () => {
      const a = await newCreator();
      await passes(a, years(30));
      env.STRIPE_IDENTITY_KEY = 'rk_test_x';
      stripe.control.badIdentityKey = true;
      const b = await newCreator();
      await passes(b, years(30));
      stripe.control.badIdentityKey = false;
      const c = await newCreator();
      await passes(c); // too long ago: Stripe leaves the date out
      for (const x of [a, b, c]) expect(await row(x)).toMatchObject({ state: 'verified', ageRead: false });
    });

    it("takes Stripe's refusal as under 18", async () => {
      const c = await newCreator();
      expect(await failsOnce(c, 'under_supported_age')).toMatchObject({ state: 'refused' });
      expect(out.alerts).toHaveLength(1);
      expect(stripe.sessions.get(await sessionOf(c)).status).toBe('canceled');
    });
  });

  describe('Stripe trouble', () => {
    it('says so plainly, keeps the money and the try, and works afterwards', async () => {
      const c = await newCreator();
      stripe.control.refuseCreate = true;
      const no = await start(c);
      expect(no.status).toBe(503);
      expect(no.body.error.message).toBe("The ID check didn't open. Your money is safe. Try again in a few minutes.");
      stripe.control.refuseCreate = false;
      expect((await start(c)).body.url).toBeTruthy(); // Stripe repeats an old refusal for the same key
      stripe.control.down = true;
      expect((await start(c)).status).toBe(503);
      stripe.control.down = false;
      expect((await start(c)).body.url).toBeTruthy();
      expect(await row(c)).toMatchObject({ attempts: 1, attemptOpen: true });
      expect(await balance(c)).toBe(4200);
    });
  });

  describe('owner', () => {
    it('shows who is checked, and marks by hand with who and when', async () => {
      const admin = await newUser('ADMIN');
      const [checked, byHand, waiting] = [await newCreator(), await newCreator(), await newCreator()];
      env.PAYOUT_ID_CHECK_ENABLED = 'false';
      await ask(waiting); // was pending before the switch
      env.PAYOUT_ID_CHECK_ENABLED = 'true';
      await passes(checked);
      await start(byHand);
      const path = `/admin/id-checks/${byHand.user.username}`;
      expect((await call(admin, 'GET', path)).body).toMatchObject({ username: byHand.user.username, idCheck: { status: 'not_checked' } });
      expect((await call(admin, 'POST', `/admin/id-checks/@${byHand.user.username.toUpperCase()}`)).body.idCheck).toMatchObject({ status: 'by_hand', by: admin.username, at: expect.any(String) });
      expect(await row(byHand)).toMatchObject({ approvedById: admin.id, approvedAt: expect.any(Date) });
      expect(stripe.sessions.get(await sessionOf(byHand)).status).toBe('canceled');
      expect(await event('canceled', await sessionOf(byHand))).toBe(200);
      await ask(checked);
      expect((await ask(byHand)).status).toBe(200);

      const { body } = await call(admin, 'GET', '/admin/payouts');
      expect(body.idCheckOn).toBe(true);
      const of = (c: Creator) => body.requests.find((r: any) => r.creatorId === c.id);
      expect([checked, byHand, waiting].map((c) => of(c).idCheck.status)).toEqual(['checked', 'by_hand', 'not_checked']);

      const pay = (c: Creator, more = {}) => call(admin, 'POST', `/admin/payouts/${of(c).id}/paid`, more);
      expect((await pay(checked)).status).toBe(200);
      expect((await pay(byHand)).status).toBe(200);
      const stop = await pay(waiting);
      expect([stop.status, stop.body.error.code]).toEqual([409, 'ID_CHECK_MISSING']);
      expect((await prisma.payoutRequest.findUniqueOrThrow({ where: { id: of(waiting).id } })).status).toBe('PENDING');
      expect((await pay(waiting, { acknowledgedNoIdCheck: 'not_checked' })).status).toBe(200);
      expect((await pay(waiting)).body.error.code).toBe('ALREADY_SETTLED');
    });

    it('needs a second yes when the ID says under 18, and only an owner may do it', async () => {
      const admin = await newUser('ADMIN');
      const mod = await newUser('MODERATOR');
      const c = await newCreator();
      await failsOnce(c, 'under_supported_age');
      const path = `/admin/id-checks/${c.user.username}`;
      for (const who of [mod, c.user]) for (const m of ['GET', 'POST']) expect((await call(who, m, path)).status).toBe(403);
      expect((await call(admin, 'POST', path)).body.error.code).toBe('ID_SAYS_UNDER_18');
      expect((await call(admin, 'POST', path, { acknowledgedUnder18: true })).body.idCheck.status).toBe('by_hand');
      expect((await ask(c)).status).toBe(200);
      expect((await call(admin, 'POST', '/admin/id-checks/nobody_here')).status).toBe(404);
    });
  });

  describe('deleting an account', () => {
    const settle = () => new Promise((r) => setTimeout(r, 250));
    const gone = (c: Creator) => prisma.payoutIdCheck.findUnique({ where: { creatorId: c.id } });
    const ways: [string, (c: Creator) => Promise<{ status: number }>][] = [
      ['in the app', (c) => call(c.user, 'DELETE', '/users/me', { confirm: 'DELETE' })],
      ['from an older app', (c) => call(c.user, 'DELETE', '/moderation/account')],
      ['by the owner', async (c) => call(await newUser('ADMIN'), 'DELETE', `/admin/users/${c.user.id}`)],
    ];
    it.each(ways)('%s closes an open session and has it erased, with the switch off too', async (_, remove) => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      env.PAYOUT_ID_CHECK_ENABLED = undefined;
      expect((await remove(c)).status).toBe(200);
      await settle();
      expect(stripe.sessions.get(id)).toMatchObject({ status: 'canceled', redaction: { status: 'processing' } });
      expect(await gone(c)).toBeNull();
    });

    it('goes ahead while Stripe is down, and erases later', async () => {
      const c = await newCreator();
      const id = await passes(c);
      await ask(c);
      stripe.control.down = true;
      expect((await call(c.user, 'DELETE', '/users/me', { confirm: 'DELETE' })).status).toBe(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: c.user.id } })).deletedAt).toBeTruthy();
      await new Promise((r) => setTimeout(r, 1500)); // the Stripe package tries twice
      expect((await gone(c))!.sessionId).toBe(id);
      stripe.control.down = false;
      await eraseIdChecksOfDeleted();
      expect(stripe.sessions.get(id).redaction).toBeTruthy();
      // A payout is still to be sent, so its owner keeps the result and nothing else.
      expect(await gone(c)).toMatchObject({ state: 'verified', sessionId: null, reportId: null });
      stripe.calls.length = 0;
      await eraseIdChecksOfDeleted();
      expect(stripe.calls).toHaveLength(0);
    });

    it('waits until Stripe has finished looking, then erases on its message', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.submit(id);
      expect((await call(c.user, 'DELETE', '/users/me', { confirm: 'DELETE' })).status).toBe(200);
      await settle();
      expect(stripe.sessions.get(id).redaction).toBeNull();
      stripe.finish(id);
      expect(await event('verified', id)).toBe(200);
      expect(stripe.sessions.get(id).redaction).toBeTruthy();
      expect(await gone(c)).toBeNull();
    });
  });

  it('keeps links, dates and Stripe words out of the logs, the database and every answer but the link itself', async () => {
    const stored = JSON.stringify(await prisma.payoutIdCheck.findMany());
    const said = logs.join('\n');
    for (const text of [stored, said]) expect(text).not.toMatch(/verify\.stripe|"(year|dob)"|words from Stripe|[sr]k_test|whsec|@test\.local/);
    for (const text of spoken) {
      expect(text).not.toMatch(/dob|words from Stripe|vs_\d|vr_\d/);
      if (text.includes('verify.stripe')) expect(Object.keys(JSON.parse(text)).sort()).toEqual(['idCheck', 'url']);
    }
  });
});
