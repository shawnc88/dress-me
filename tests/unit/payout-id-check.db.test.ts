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

const out = vi.hoisted(() => ({ stripe: null as any, alerts: [] as any[], alertsDown: false }));
vi.mock('../../server/node_modules/stripe/esm/stripe.esm.node.js', async (real) => {
  const { startFakeStripe } = await import('../helpers/fakeStripeIdentity');
  const Real = ((await real()) as any).default;
  out.stripe = await startFakeStripe();
  return { default: function (key: string, config: object) { return new Real(key, { ...config, host: '127.0.0.1', port: out.stripe.port, protocol: 'http' }); } };
});
vi.mock('../../server/src/index', () => ({
  io: { to: () => ({ emit: () => {} }), in: () => ({ disconnectSockets: () => {} }), of: () => ({ sockets: new Map() }) },
}));
vi.mock('../../server/src/services/email', () => ({ sendModerationAlert: async () => {}, sendOwnerEmail: async () => {} }));
vi.mock('../../server/src/services/ownerAlerts', () => ({ alertOwners: async (a: unknown) => { if (!out.alertsDown) out.alerts.push(a); return !out.alertsDown; } }));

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
  const { ageRouter } = await import('../../server/src/routes/age');
  const { isClosed } = await import('../../server/src/services/closedAccounts');
  const { sweepClosedAccounts } = await import('../../server/src/services/birthDate');
  const { eraseIdChecksOfDeleted, sweepIdChecks } = await import('../../server/src/services/payoutIdCheck');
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
    app.use('/age', ageRouter);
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
    Object.assign(stripe.control, { down: false, refuseCreate: false, breakCreate: false, badIdentityKey: false, slowMs: 0 });
    stripe.calls.length = 0;
    out.alerts.length = 0;
    out.alertsDown = false;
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
      // Stripe does not say "under 18", so neither do we.
      expect(out.alerts[0].body).toContain('turned');
      expect(out.alerts[0].body).not.toContain('under 18'); // the username has digits of its own
      expect((await call(await newUser('ADMIN'), 'GET', `/admin/id-checks/${c.user.username}`)).body.idCheck.status).toBe('age_refused');
    });

    it('tells the owner about a refusal later when the alert could not be saved', async () => {
      const c = await newCreator();
      out.alertsDown = true;
      await failsOnce(c, 'under_supported_age');
      expect(await row(c)).toMatchObject({ state: 'refused', ownersToldAt: null });
      out.alertsDown = false;
      await sweepIdChecks(); // too soon: it may be on its way
      const mine = () => out.alerts.filter((a) => a.aboutUserId === c.user.id);
      expect(mine()).toHaveLength(0);
      await prisma.payoutIdCheck.update({ where: { creatorId: c.id }, data: { checkedAt: new Date(Date.now() - 3_600_000) } });
      env.PAYOUT_ID_CHECK_ENABLED = undefined;
      await sweepIdChecks();
      expect(mine()).toHaveLength(0);
      env.PAYOUT_ID_CHECK_ENABLED = 'true';
      await sweepIdChecks();
      await sweepIdChecks();
      expect(mine()).toHaveLength(1);
      expect((await row(c)).ownersToldAt).toBeTruthy();
    });

    it('hears about a refusal even when the message was lost and nobody came back', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.submit(id);
      await event('processing', id);
      stripe.finish(id, { code: 'under_supported_age' });
      await sweepIdChecks();
      expect(await row(c)).toMatchObject({ state: 'refused' });
      expect(out.alerts.filter((a) => a.aboutUserId === c.user.id)).toHaveLength(1);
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

    it('gives the place in the month back when Stripe refuses to open a check, and only then', async () => {
      env.PAYOUT_ID_CHECK_MONTHLY_MAX = 2;
      stripe.control.refuseCreate = true;
      stripe.control.slowMs = 30;
      const early = [await newCreator(), await newCreator()];
      for (const c of early) await Promise.all([start(c), start(c), start(c)]);
      expect(await people()).toBe(0);
      Object.assign(stripe.control, { refuseCreate: false, slowMs: 0 });
      const third = await newCreator();
      expect((await start(third)).body.url).toBeTruthy();
      // No answer is not a refusal: a check may have been opened.
      stripe.control.down = true;
      expect((await start(early[0])).status).toBe(503);
      stripe.control.down = false;
      expect(await people()).toBe(2);
      stripe.control.breakCreate = true; // nor is trouble at Stripe
      expect((await start(early[0])).status).toBe(503);
      stripe.control.breakCreate = false;
      expect(await people()).toBe(2);
      expect((await start(early[1])).body.idCheck.state).toBe('full');
      expect((await start(early[0])).body.url).toBeTruthy();
      expect(await row(early[0])).toMatchObject({ attempts: 1, attemptOpen: true });
      expect(await people()).toBe(2);
    });

    it('keeps the place of someone whose check already cost money', async () => {
      const c = await newCreator();
      await failsOnce(c);
      stripe.sessions.get(await sessionOf(c)).status = 'canceled';
      stripe.control.refuseCreate = true;
      expect((await start(c)).status).toBe(503);
      expect(await people()).toBe(1);
    });
  });

  it('lets one person ask Stripe only so often', async () => {
    const [c, other] = [await newCreator(), await newCreator()];
    await start(c);
    const all = await Promise.all(Array.from({ length: 40 }, () => call(c.user, 'POST', '/threads/payout-check/refresh')));
    expect(all.filter((r) => r.status === 200)).toHaveLength(29);
    const no = await start(c);
    expect(no).toMatchObject({ status: 429, body: { error: { message: expect.stringContaining('Try again in a minute') } } });
    expect((await start(other)).body.url).toBeTruthy();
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
      expect((await call(admin, 'GET', `/admin/id-checks/@${byHand.user.username.toUpperCase()}`)).body.creatorId).toBe(byHand.id);
      expect((await call(admin, 'GET', path)).body).toMatchObject({ creatorId: byHand.id, username: byHand.user.username, idCheck: { status: 'not_checked' } });
      expect((await call(admin, 'POST', `/admin/id-checks/${byHand.id}`)).body.idCheck).toMatchObject({ status: 'by_hand', by: admin.username, at: expect.any(String) });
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

    it('needs a second yes after a refusal for age, and only an owner may do it', async () => {
      const admin = await newUser('ADMIN');
      const mod = await newUser('MODERATOR');
      const c = await newCreator();
      await failsOnce(c, 'under_supported_age');
      const path = `/admin/id-checks/${c.id}`;
      for (const who of [mod, c.user]) for (const m of ['GET', 'POST']) expect((await call(who, m, path)).status).toBe(403);
      expect((await call(admin, 'POST', path)).body.error.code).toBe('ID_AGE_REFUSED');
      expect((await call(admin, 'POST', path, { acknowledgedAgeRefused: true })).body.idCheck.status).toBe('by_hand');
      expect((await ask(c)).status).toBe(200);
      for (const m of ['GET', 'POST']) expect((await call(admin, m, '/admin/id-checks/nobody_here')).status).toBe(404);
    });

    it('finds the person who was typed, never someone with a name that looks alike', async () => {
      const admin = await newUser('ADMIN');
      const t = `${Date.now()}`.slice(-8);
      const named = async (username: string) => {
        const c = await newCreator();
        await prisma.user.update({ where: { id: c.user.id }, data: { username } });
        return c;
      };
      const look = async (name: string) => { const r = await call(admin, 'GET', `/admin/id-checks/${encodeURIComponent(name)}`); return r.body.creatorId ?? r.status; };
      const wrong = await named(`annaXlee${t}`);
      expect([await look(`anna_lee${t}`), await look(`ANNA_LEE${t}`), await look(`anna%${t}`), await look('%')]).toEqual([404, 404, 404, 404]);
      const right = await named(`anna_lee${t}`);
      expect([await look(`anna_lee${t}`), await look(`Anna_Lee${t}`)]).toEqual([right.id, right.id]);
      const [big, small] = [await named(`Mia${t}`), await named(`mia${t}`)];
      expect([await look(`Mia${t}`), await look(`mia${t}`), await look(`MIA${t}`)]).toEqual([big.id, small.id, 409]);
      await call(admin, 'POST', `/admin/id-checks/${right.id}`);
      expect([(await ask(right)).status, (await ask(wrong)).status]).toEqual([200, 403]);
    });

    it('still hears that someone is under 18 after marking them by hand while Stripe was looking', async () => {
      env.STRIPE_IDENTITY_KEY = 'rk_test_x';
      const admin = await newUser('ADMIN');
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.submit(id);
      await event('processing', id);
      const path = `/admin/id-checks/${c.id}`;
      expect((await call(admin, 'POST', path)).body.idCheck.status).toBe('by_hand');
      expect((await ask(c)).status).toBe(200); // asked before Stripe was done
      stripe.finish(id, { dob: { year: new Date().getUTCFullYear() - 12, month: 1, day: 1 } });
      expect(await event('verified', id)).toBe(200);
      expect(out.alerts).toHaveLength(1);
      expect(out.alerts[0].body).toContain('look at any payout that is waiting');
      const waiting = (await call(admin, 'GET', '/admin/payouts')).body.requests.find((r: any) => r.creatorId === c.id);
      expect(waiting.idCheck).toMatchObject({ status: 'under_18', by: null, ageRead: true });
      expect((await call(admin, 'POST', `/admin/payouts/${waiting.id}/paid`, {})).body.error.code).toBe('ID_CHECK_MISSING');
      expect((await payouts(c)).idCheck.state).toBe('refused');
      // Now they know, and may decide again.
      expect((await call(admin, 'POST', path)).body.error.code).toBe('ID_AGE_REFUSED');
      expect((await call(admin, 'POST', path, { acknowledgedAgeRefused: true })).body.idCheck).toMatchObject({ status: 'by_hand', by: admin.username });
      expect((await payouts(c)).idCheck.state).toBe('passed');
    });

    it('reads an answer that never reached us before marking by hand, and is not stopped by Stripe being down', async () => {
      const admin = await newUser('ADMIN');
      const c = await newCreator();
      await start(c);
      stripe.finish(await sessionOf(c), { code: 'under_supported_age' });
      expect((await call(admin, 'POST', `/admin/id-checks/${c.id}`)).body.error.code).toBe('ID_AGE_REFUSED');
      const other = await newCreator();
      await start(other);
      stripe.control.down = true;
      expect((await call(admin, 'POST', `/admin/id-checks/${other.id}`)).body.idCheck.status).toBe('by_hand');
      // The link they still had is closed once Stripe is back.
      stripe.control.down = false;
      const id = await sessionOf(other);
      expect(stripe.sessions.get(id).status).toBe('requires_input');
      await sweepIdChecks();
      expect(stripe.sessions.get(id).status).toBe('canceled');
      expect((await payouts(other)).idCheck.state).toBe('passed');
      expect((await start(other)).body.url).toBeUndefined();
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

  describe('an account closed for a birthday under 18', () => {
    const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
    const year = new Date().getUTCFullYear();
    const close = async (c: Creator) => {
      expect((await call(c.user, 'POST', '/age', { year: year - 15, month: 5, day: 1, closes: true })).body).toEqual({ status: 'under_18' });
      await settle();
    };
    const reopen = async (c: Creator) => {
      expect((await call(await newUser('ADMIN'), 'PUT', `/admin/users/${c.user.id}/birth-date`, { year: 1990, month: 5, day: 1 })).body).toEqual({ ageStatus: 'adult' });
      await settle();
    };
    const aboutId = () => out.alerts.filter((a) => a.type === 'owner_age');

    it.each([['on', 'true'], ['off', undefined]])('stops an unfinished check, with the switch %s, and the try is still there when it opens again', async (_, enabled) => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      env.PAYOUT_ID_CHECK_ENABLED = enabled;
      await close(c);
      expect(stripe.sessions.get(id)).toMatchObject({ status: 'canceled', redaction: null });
      env.PAYOUT_ID_CHECK_ENABLED = 'true';
      expect(await event('canceled', id)).toBe(200);
      for (const r of [await start(c), await ask(c), await call(c.user, 'POST', '/threads/payout-check/refresh'), await call(c.user, 'GET', '/threads/payouts')]) {
        expect([r.status, r.body.error.code]).toEqual([403, 'ACCOUNT_CLOSED']);
      }
      expect([creates().length, await balance(c), await prisma.payoutRequest.count({ where: { creatorId: c.id } })]).toEqual([1, 4200, 0]);

      await reopen(c);
      expect((await start(c)).body).toMatchObject({ url: expect.stringContaining('verify.stripe'), idCheck: { state: 'open', triesLeft: 3 } });
      expect([await sessionOf(c) === id, await people()]).toEqual([false, 1]);
    });

    it('never asks Stripe about someone who had no check, or whose check is done', async () => {
      const [none, done] = [await newCreator(), await newCreator()];
      await passes(done);
      stripe.calls.length = 0;
      await close(none);
      await close(done);
      expect(stripe.calls).toHaveLength(0);
      await reopen(done);
      expect((await ask(done)).status).toBe(200); // the result was kept
    });

    it('is not opened by an ID that passes, and a check that fails while closed is stopped', async () => {
      const [pass, fail] = [await newCreator(), await newCreator()];
      for (const [c, code] of [[pass, undefined], [fail, 'document_unverified_other']] as const) {
        await start(c);
        const id = await sessionOf(c);
        stripe.submit(id);
        await close(c); // Stripe is looking: it can't be stopped now
        expect(stripe.sessions.get(id).status).toBe('processing');
        stripe.finish(id, { code });
        expect(await event(code ? 'requires_input' : 'verified', id)).toBe(200);
        expect(await isClosed(c.user.id)).toBe(true);
        expect((await ask(c)).body.error.code).toBe('ACCOUNT_CLOSED');
      }
      expect((await row(pass)).state).toBe('verified');
      expect(stripe.sessions.get(await sessionOf(fail)).status).toBe('canceled');
    });

    it('closes while Stripe is down, and the hourly check stops the ID check later', async () => {
      const c = await newCreator();
      await start(c);
      const id = await sessionOf(c);
      stripe.control.down = true;
      await close(c);
      expect(await isClosed(c.user.id)).toBe(true);
      await settle(1500); // the Stripe package tries twice
      expect(stripe.sessions.get(id).status).toBe('requires_input');
      expect(out.alerts.some((a) => a.type === 'owner_closed' && a.aboutUserId === c.user.id)).toBe(true);
      stripe.control.down = false;
      await sweepClosedAccounts();
      expect(stripe.sessions.get(id).status).toBe('canceled');
    });

    it('gets no payout, even in the seconds before the list of closed accounts is read again', async () => {
      const c = await newCreator();
      await passes(c);
      expect(await isClosed(c.user.id)).toBe(false);
      await prisma.ageCheck.create({ data: { userId: c.user.id, birthDate: new Date(Date.UTC(year - 15, 4, 1)) } });
      for (const enabled of ['true', undefined]) {
        env.PAYOUT_ID_CHECK_ENABLED = enabled;
        expect((await ask(c)).body.error.code).toBe('ACCOUNT_CLOSED');
      }
      expect([await balance(c), await prisma.payoutRequest.count({ where: { creatorId: c.id } })]).toEqual([4200, 0]);
    });

    it('keeps a waiting payout for the owner to decide, marked closed and with how the ID stands', async () => {
      const admin = await newUser('ADMIN');
      env.PAYOUT_ID_CHECK_ENABLED = undefined;
      const c = await newCreator();
      await ask(c);
      await close(c);
      const mine = async () => (await call(admin, 'GET', '/admin/payouts')).body.requests.find((r: any) => r.creatorId === c.id);
      const off = await mine();
      expect(off).toMatchObject({ status: 'PENDING', creator: { closed: true } });
      expect(off).not.toHaveProperty('idCheck');

      env.PAYOUT_ID_CHECK_ENABLED = 'true';
      expect(await mine()).toMatchObject({ status: 'PENDING', creator: { closed: true }, idCheck: { status: 'not_checked' } });
      const pay = (body: object) => call(admin, 'POST', `/admin/payouts/${off.id}/paid`, body);
      expect((await pay({})).body.error.code).toBe('ID_CHECK_MISSING');
      expect((await mine()).status).toBe('PENDING');
      expect((await pay({ acknowledgedNoIdCheck: 'not_checked' })).status).toBe(200);
      expect(await mine()).toMatchObject({ status: 'PAID', creator: { closed: true } });
    });

    it('cannot be marked by hand until the birthday is corrected', async () => {
      const admin = await newUser('ADMIN');
      const c = await newCreator();
      await start(c);
      await close(c);
      expect((await call(admin, 'GET', `/admin/id-checks/${c.user.username}`)).body).toMatchObject({ creatorId: c.id, closed: true, idCheck: { status: 'not_checked' } });
      const mark = () => call(admin, 'POST', `/admin/id-checks/${c.id}`, { acknowledgedAgeRefused: true });
      const no = await mark();
      expect([no.status, no.body.error.message]).toEqual([409, 'This account is closed. Correct the birthday first.']);
      expect((await row(c)).approvedAt).toBeNull();

      await reopen(c);
      const yes = await mark();
      expect(yes.body.idCheck.status).toBe('by_hand');
      expect(yes.body).not.toHaveProperty('closed');
      expect((await ask(c)).status).toBe(200);
    });

    it('an ID under 18 closes nothing by itself, and a corrected birthday does not undo the refusal', async () => {
      env.STRIPE_IDENTITY_KEY = 'rk_test_identity';
      const young = { year: year - 15, month: 5, day: 1 };
      const [open, closed] = [await newCreator(), await newCreator()];
      await passes(open, young);
      await sweepClosedAccounts();
      expect(await isClosed(open.user.id)).toBe(false);
      expect((await payouts(open)).idCheck.state).toBe('refused');
      expect(aboutId()).toHaveLength(1);
      expect(aboutId()[0].body).toContain('Nothing else about their account has changed');

      await start(closed);
      const id = await sessionOf(closed);
      stripe.submit(id);
      await close(closed);
      stripe.finish(id, { dob: young });
      expect(await event('verified', id)).toBe(200);
      expect(aboutId()).toHaveLength(2);
      expect(aboutId()[1].body).toContain('already closed because of their birthday');
      await reopen(closed);
      expect((await ask(closed)).body.error).toMatchObject({ code: 'ID_CHECK_NEEDED', message: expect.stringContaining('18 or over') });
    });

    it('has the ID check erased at Stripe when the closed account is deleted', async () => {
      const c = await newCreator();
      const id = await passes(c);
      await close(c);
      expect((await call(c.user, 'DELETE', '/users/me', { confirm: 'DELETE' })).status).toBe(200);
      await settle();
      expect(stripe.sessions.get(id).redaction).toBeTruthy();
      expect(await prisma.payoutIdCheck.count({ where: { creatorId: c.id } })).toBe(0);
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
