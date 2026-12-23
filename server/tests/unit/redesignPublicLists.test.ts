import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'net';

// ─── Harness ──────────────────────────────────────────────────────────────
// Who may be seen, by whom. The routes run on a real express app over a small
// in-memory store that really evaluates the `where` each handler sends, so a
// dropped filter shows up as a leaked row, not as a changed argument.

const h = vi.hoisted(() => {
  const db: Record<string, any[]> = {
    user: [], creatorProfile: [], stream: [], userBlock: [], viewerSession: [],
    streamRsvp: [], chatMessage: [], fanSubscription: [], fanSubGrant: [], gift: [], streamLike: [], ageCheck: [],
  };
  const link = (table: string, row: any) => {
    if (!row) return row;
    if (table === 'stream') return { ...row, polls: [], creator: link('creatorProfile', db.creatorProfile.find((c) => c.id === row.creatorId)) };
    if (table === 'creatorProfile' || table === 'chatMessage') return { ...row, user: db.user.find((u) => u.id === row.userId) };
    return row;
  };
  const test = (value: any, cond: any): boolean => {
    if (cond === undefined) return true;
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return value === cond;
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      if (op === 'in') return arg.includes(value);
      if (op === 'notIn') return !arg.includes(value);
      if (op === 'gte') return value != null && value >= arg;
      if (op === 'gt') return value != null && value > arg;
      if (op === 'lt') return value != null && value < arg;
      if (op === 'startsWith') return String(value).startsWith(arg);
      if (op === 'not') return !test(value, arg);
      throw new Error(`unhandled operator ${op}`);
    });
  };
  const OPS = ['in', 'notIn', 'gte', 'gt', 'lt', 'startsWith', 'not'];
  const match = (row: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, cond]: [string, any]) => {
      if (cond === undefined) return true;
      if (k === 'OR') return cond.some((w: any) => match(row, w));
      if (k === 'AND') return cond.every((w: any) => match(row, w));
      if (k === 'NOT') return cond.every((w: any) => !match(row, w));
      if (k.includes('_')) return match(row, cond); // compound unique key
      const nested = cond && typeof cond === 'object' && !(cond instanceof Date) && !Object.keys(cond).some((o) => OPS.includes(o));
      return nested ? !!row[k] && match(row[k], cond) : test(row[k], cond);
    });
  const model = (table: string) => {
    const rows = (args: any) => {
      let out = db[table].map((r) => link(table, r)).filter((r) => match(r, args?.where));
      const by = [args?.orderBy ?? []].flat().flatMap((o: any) => Object.entries(o));
      out = out.sort((a, b) => {
        for (const [key, dir] of by) if (a[key] !== b[key]) return (a[key] > b[key] ? 1 : -1) * (dir === 'desc' ? -1 : 1);
        return 0;
      });
      const from = args?.skip ?? 0;
      return out.slice(from, from + (args?.take ?? out.length));
    };
    const write = (args: any) => {
      const hit = db[table].filter((r) => match(link(table, r), args.where));
      for (const r of hit)
        for (const [k, v] of Object.entries<any>(args.data))
          r[k] = v?.increment ? r[k] + v.increment : v?.decrement ? r[k] - v.decrement : v;
      return hit;
    };
    return {
      findMany: async (a: any) => rows(a),
      groupBy: async (a: any) => [...new Set(rows(a).map((r) => r[a.by[0]]))].map((v) => ({ [a.by[0]]: v, _count: { _all: rows(a).filter((r) => r[a.by[0]] === v).length } })),
      findUnique: async (a: any) => rows(a)[0] ?? null,
      findFirst: async (a: any) => rows(a)[0] ?? null,
      count: async (a: any) => rows(a).length,
      updateMany: async (a: any) => ({ count: write(a).length }),
      update: async (a: any) => write(a)[0],
      create: async (a: any) => {
        const row = { id: `${table}_${db[table].length}`, joinedAt: new Date(), leftAt: null, ...a.data };
        db[table].push(row);
        return row;
      },
    };
  };
  return { db, model, caller: null as any, emits: [] as any[] };
});

vi.mock('../../src/middleware/auth', () => ({
  authenticate: (req: any, res: any, next: any) => (h.caller ? ((req.user = h.caller), next()) : res.status(401).end()),
  optionalAuth: (req: any, _res: any, next: any) => { if (h.caller) req.user = h.caller; next(); },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../../src/utils/prisma', () => {
  const prisma: any = { feedEvent: { create: async () => ({}) } };
  for (const t of Object.keys(h.db)) prisma[t] = h.model(t);
  return { prisma, default: prisma };
});
vi.mock('../../src/services/streaming/mux', () => ({ isMuxConfigured: () => false, isSigningConfigured: () => false }));
vi.mock('../../src/services/streaming/livekit', () => ({ isLivekitConfigured: () => false }));
vi.mock('../../src/services/streaming/chat', () => ({ getSubscriptionBadge: async () => null }));
vi.mock('../../src/services/viewerFlair', () => ({ getViewerFlair: async () => ({ level: 0, club: false, plus: false }) }));
vi.mock('../../src/services/fanGrants', () => ({ getActiveFanSubGrant: async () => null }));
vi.mock('../../src/services/moneyMoments', () => ({ getMoneyMoments: async () => [] }));
vi.mock('../../src/services/recurrence', () => ({ rollRecurringShow: async () => {} }));
vi.mock('../../src/services/plus', () => ({ isPlus: async () => false }));

let base = '';
let server: any;
const ago = (s: number) => new Date(Date.now() - s * 1000);
const call = async (path: string, as: string | null = null, body?: unknown) => {
  h.caller = as ? { userId: as, role: as === 'staff' ? 'ADMIN' : 'VIEWER' } : null;
  const res = await fetch(base + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

beforeAll(async () => {
  const { streamRouter } = await import('../../src/routes/streams');
  const { replayRouter } = await import('../../src/routes/replays');
  const { engagementRouter } = await import('../../src/routes/engagement');
  const { viralRouter } = await import('../../src/routes/viral');
  const app = express();
  app.use(express.json());
  app.locals.io = {
    to: () => {
      let except: string[] = [];
      const chain = {
        except: (rooms: string[]) => { except = rooms; return chain; },
        emit: (event: string, payload: any) => h.emits.push({ event, payload, except }),
      };
      return chain;
    },
  };
  app.use('/api/streams', streamRouter);
  app.use('/api/replays', replayRouter);
  app.use('/api/engagement', engagementRouter);
  app.use('/api/viral', viralRouter);
  app.use((err: any, _q: any, res: any, _n: any) => res.status(err.statusCode || err.status || 500).json({ error: err.message }));
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server?.close());

/** Every creator has one live, one booked and two recorded shows. */
beforeEach(() => {
  for (const t of Object.keys(h.db)) h.db[t].length = 0;
  h.emits.length = 0;
  const user = (id: string, extra = {}) =>
    h.db.user.push({ id, username: id, displayName: id, avatarUrl: null, hiddenFromPublic: false, ...extra });
  for (const id of ['fan', 'dee', 'rude', 'staff']) user(id);
  user('ghost', { hiddenFromPublic: true });
  for (const [id, extra] of [
    ['ok', {}], ['hid', { hiddenFromPublic: true }], ['gone', { username: 'deleted_9' }], ['blk', {}], ['blkr', {}],
    ['house', { username: 'bwm.nights' }],
  ] as const) {
    user(id, extra);
    h.db.creatorProfile.push({ id: `c_${id}`, userId: id, totalEarnings: 5 });
    h.db.ageCheck.push({ userId: id, birthDate: new Date('1990-05-01'), timeZone: null });
    const show = (kind: string, extra: object) => h.db.stream.push({
      id: `${id}_${kind}`, creatorId: `c_${id}`, title: kind, streamType: 'PUBLIC', viewerCount: 0, peakViewers: 0,
      muxStreamKey: 'SECRET', replayUrl: null, scheduledFor: null, startedAt: null, endedAt: null, ...extra,
    });
    show('live', { status: 'LIVE', startedAt: ago(60) });
    show('soon', { status: 'SCHEDULED', scheduledFor: ago(-3600) });
    show('rec', { status: 'ENDED', startedAt: ago(7200), endedAt: ago(3600), replayUrl: `https://stream.mux.com/${id}.m3u8` });
  }
  h.db.userBlock.push({ blockerId: 'fan', blockedId: 'blk' }, { blockerId: 'blkr', blockedId: 'fan' }, { blockerId: 'fan', blockedId: 'rude' });
  const ok = h.db.stream.find((s) => s.id === 'ok_live');
  for (const type of ['PREMIUM', 'ELITE', 'PRIVATE'])
    for (const kind of ['live', 'soon', 'rec'])
      h.db.stream.push({ ...h.db.stream.find((s) => s.id === `ok_${kind}`), id: `ok_${kind}_${type}`, streamType: type });
  expect(ok).toBeTruthy();
});

const ids = (rows: any[]) => rows.map((r) => r.id).sort();

describe('GET /api/streams', () => {
  for (const [status, kind] of [['LIVE', 'live'], ['SCHEDULED', 'soon'], ['ENDED', 'rec']]) {
    it(`${status}: open shows from listable accounts only`, async () => {
      const out = await call(`/api/streams?status=${status}`);
      expect(ids(out.body.streams)).toEqual(['blk', 'blkr', 'house', 'ok'].map((c) => `${c}_${kind}`));
      expect(JSON.stringify(out.body)).not.toMatch(/SECRET|totalEarnings/);
    });
    it(`${status}: a signed-in viewer never sees a block, in either direction`, async () => {
      const out = await call(`/api/streams?status=${status}`, 'fan');
      expect(ids(out.body.streams)).toEqual([`house_${kind}`, `ok_${kind}`]);
    });
  }
});

describe('members-only shows in the list', () => {
  const live = async (as: string | null) => ids((await call('/api/streams?status=LIVE', as)).body.streams).filter((id) => id.startsWith('ok_'));
  it('are listed for the owner, a member and someone gifted a seat, and nobody else', async () => {
    const all = ['ok_live', 'ok_live_ELITE', 'ok_live_PREMIUM', 'ok_live_PRIVATE'];
    h.db.fanSubscription.push({ userId: 'dee', creatorId: 'c_ok', status: 'ACTIVE' }, { userId: 'fan', creatorId: 'c_ok', status: 'EXPIRED' });
    h.db.fanSubGrant.push({ recipientUserId: 'rude', creatorId: 'c_ok', status: 'ACTIVE', currentPeriodEnd: ago(-3600) });
    for (const who of ['ok', 'dee', 'rude']) expect(await live(who), who).toEqual(all);
    for (const who of ['fan', null]) expect(await live(who)).toEqual(['ok_live']);
  });
});

describe('who else finds a show in the list', () => {
  const list = async (status: string, as: string) => ids((await call(`/api/streams?status=${status}`, as)).body.streams);
  it('staff see members-only shows, but no hidden accounts', async () => {
    const seen = await list('LIVE', 'staff');
    expect(seen).toEqual(expect.arrayContaining(['ok_live', 'ok_live_ELITE', 'ok_live_PREMIUM', 'ok_live_PRIVATE']));
    expect(seen).not.toContain('hid_live');
  });
  it('a hidden creator finds their own booked show, and nobody else does', async () => {
    expect(await list('SCHEDULED', 'hid')).toContain('hid_soon');
    for (const who of ['ok', 'staff']) expect(await list('SCHEDULED', who)).not.toContain('hid_soon');
  });
});

describe('going live, asked twice', () => {
  const go = (id: string) => call(`/api/streams/${id}/live`, 'ok', {});
  it('leaves a show that is on air on air, and still starts a booked one', async () => {
    const status = (id: string) => h.db.stream.find((s) => s.id === id).status;
    expect((await go('ok_live')).body.stream).toMatchObject({ id: 'ok_live', status: 'LIVE' });
    expect(status('ok_live')).toBe('LIVE');
    expect((await go('ok_soon')).status).toBe(200);
    expect(status('ok_soon')).toBe('SCHEDULED');
    expect((await call('/api/streams/ok_live/live', 'dee', {})).status).toBe(403);
  });
});

describe('a show nobody ended', () => {
  it('is closed after 2 hours with nobody in it', async () => {
    const show = h.db.stream.find((s) => s.id === 'ok_live');
    show.startedAt = ago(3 * 3600);
    await call('/api/streams?status=LIVE');
    expect(show.status).toBe('ENDED');
    expect(h.db.stream.find((s) => s.id === 'blk_live').status).toBe('LIVE');
  });
});

describe('gift leaderboard of a show', () => {
  it('gives everyone the total, and names to signed-in viewers only', async () => {
    for (const [senderId, threads] of [['dee', 10], ['rude', 50], ['ghost', 5]] as const)
      h.db.gift.push({ streamId: 'ok_live', senderId, threads, scoreMultiplier: 1 });
    expect((await call('/api/viral/leaderboard/ok_live')).body).toEqual({ leaderboard: [], total: 65 });
    const seen = (await call('/api/viral/leaderboard/ok_live', 'fan')).body;
    expect(seen.total).toBe(65);
    expect(seen.leaderboard.map((l: any) => l.user.username)).toEqual(['dee']);
  });
});

describe('one show', () => {
  it('is 404 for a blocked viewer, on every read', async () => {
    for (const c of ['blk', 'blkr'])
      for (const tail of ['', '/rsvps', '/chat-preview', '/status'])
        expect((await call(`/api/streams/${c}_live${tail}`, 'fan')).status, c + tail).toBe(404);
  });
  it('still opens for guests, the owner and staff', async () => {
    for (const who of [null, 'blk', 'staff']) expect((await call('/api/streams/blk_live', who)).status).toBe(200);
  });
  it('lists reminder names for the owner only', async () => {
    for (const userId of ['dee', 'ghost']) h.db.streamRsvp.push({ streamId: 'ok_soon', userId, createdAt: new Date() });
    expect((await call('/api/streams/ok_soon/rsvps', 'ok')).body).toMatchObject({ count: 2, people: [{ id: 'dee' }] });
    for (const who of [null, 'dee', 'staff']) expect((await call('/api/streams/ok_soon/rsvps', who)).body).not.toHaveProperty('people');
  });
  it('chat preview: nothing for guests, no blocked senders', async () => {
    for (const userId of ['dee', 'rude', 'ghost'])
      h.db.chatMessage.push({ id: userId, streamId: 'ok_live', isDeleted: false, type: 'TEXT', content: 'hi', userId, createdAt: new Date() });
    expect((await call('/api/streams/ok_live/chat-preview')).body.messages).toEqual([]);
    expect(ids((await call('/api/streams/ok_live/chat-preview', 'fan')).body.messages)).toEqual(['dee']);
  });
});

describe('GET /api/replays/recent', () => {
  it('leaves out hidden, deleted, house and members-only recordings', async () => {
    const out = await call('/api/replays/recent');
    expect(ids(out.body.replays)).toEqual(['blk_rec', 'blkr_rec', 'ok_rec']);
    expect(out.body.replays[0]).toMatchObject({ seconds: 3600, playbackId: expect.any(String) });
    expect(JSON.stringify(out.body)).not.toContain('SECRET');
  });
  it('keeps a recording whose show moved on to ARCHIVED', async () => {
    h.db.stream.find((s) => s.id === 'ok_rec').status = 'ARCHIVED';
    expect(ids((await call('/api/replays/recent')).body.replays)).toContain('ok_rec');
  });
  it('leaves out blocks both ways', async () => {
    expect(ids((await call('/api/replays/recent', 'fan')).body.replays)).toEqual(['ok_rec']);
  });
  it('needs a minute of show, two per creator at most, inside the free window', async () => {
    const rec = h.db.stream.find((s) => s.id === 'ok_rec');
    h.db.stream.push(
      { ...rec, id: 'short', startedAt: ago(100), endedAt: ago(50) },
      { ...rec, id: 'old', startedAt: ago(86400 * 15 + 600), endedAt: ago(86400 * 15) },
      { ...rec, id: 'second', startedAt: ago(9000), endedAt: ago(8000) },
      { ...rec, id: 'third', startedAt: ago(19000), endedAt: ago(18000) },
    );
    expect(ids((await call('/api/replays/recent', 'fan')).body.replays)).toEqual(['ok_rec', 'second']);
  });
});

describe('who is in the room', () => {
  const sit = (id: string, userId: string | null, seen = 5) =>
    h.db.viewerSession.push({ id, streamId: 'ok_live', userId, isActive: true, joinedAt: ago(100 - h.db.viewerSession.length), lastSeenAt: ago(seen), leftAt: null });

  it('names people to signed-in viewers only, without the host, hidden, blocked or stale', async () => {
    sit('1', 'dee'); sit('2', 'dee'); sit('3', 'ok'); sit('4', 'ghost'); sit('5', 'rude'); sit('6', null); sit('7', 'staff', 60);
    const seen = (await call('/api/engagement/ok_live/people', 'fan')).body;
    expect(seen).toEqual({ people: [{ ...seen.people[0], id: 'dee' }], total: 1, guests: 1 });
    expect((await call('/api/engagement/ok_live/people')).body).toEqual({ people: [], total: 2, guests: 1 });
  });
  it('follows the access rule of the show', async () => {
    expect((await call('/api/engagement/ok_live_PREMIUM/people', 'fan')).status).toBe(403);
    expect((await call('/api/engagement/blkr_live/people', 'fan')).status).toBe(404);
  });
  it('a session is pinged and left by its owner only, and leaves once', async () => {
    const { sessionId } = (await call('/api/engagement/ok_live/join', 'fan', {})).body;
    const room = h.db.stream.find((s) => s.id === 'ok_live');
    await call('/api/engagement/ok_live/join', 'dee', {});
    expect(room.viewerCount).toBe(2);
    for (const who of ['dee', null])
      for (const verb of ['ping', 'leave'])
        expect((await call(`/api/engagement/ok_live/${verb}`, who, { sessionId })).status).toBe(403);
    await call('/api/engagement/ok_live/leave', 'fan', { sessionId });
    await call('/api/engagement/ok_live/leave', 'fan', { sessionId });
    expect(room.viewerCount).toBe(1);
    // Leaving is final; a late heartbeat does not bring them back.
    await call('/api/engagement/ok_live/ping', 'fan', { sessionId });
    expect((await call('/api/engagement/ok_live/viewer-count')).body.count).toBe(1);
  });
  it('a guest keeps counting while pinging, and a sleeping phone comes back', async () => {
    const { sessionId } = (await call('/api/engagement/ok_live/join', null, {})).body;
    const row = h.db.viewerSession.find((s) => s.id === sessionId);
    row.lastSeenAt = ago(120);
    expect((await call('/api/engagement/ok_live/viewer-count')).body.count).toBe(0);
    expect((await call('/api/engagement/ok_live/ping', null, { sessionId })).status).toBe(200);
    expect((await call('/api/engagement/ok_live/viewer-count')).body.count).toBe(1);
  });
  it('announces nobody hidden, and keeps blocked people out of the announcement', async () => {
    await call('/api/engagement/ok_live/join', 'ghost', {});
    expect(h.emits).toEqual([]);
    await call('/api/engagement/ok_live/join', 'fan', {});
    expect(h.emits[0].payload.user).not.toHaveProperty('hiddenFromPublic');
    expect(h.emits[0].except.sort()).toEqual(['user:blk', 'user:blkr', 'user:rude']);
  });
});

describe('a members-only show, seen from outside', () => {
  it('gives nothing that plays it, on any read', async () => {
    for (const kind of ['live', 'rec']) {
      const show = h.db.stream.find((s) => s.id === `ok_${kind}_PREMIUM`);
      Object.assign(show, { muxPlaybackId: 'PLAYME', replayUrl: 'https://stream.mux.com/PLAYME.m3u8', thumbnailUrl: 'https://image.mux.com/PLAYME/thumbnail.jpg' });
      for (const who of [null, 'fan'])
        for (const tail of ['', '/status', '/diagnostics']) {
          const out = await call(`/api/streams/${show.id}${tail}`, who);
          expect(out.status, tail).toBe(200);
          expect(JSON.stringify(out.body), kind + tail).not.toContain('PLAYME');
        }
      const own = async (tail: string) => JSON.stringify((await call(`/api/streams/${show.id}${tail}`, 'ok')).body);
      expect(await own(''), kind).toContain('PLAYME');
      // These two never say how to play it, whoever asks.
      for (const tail of ['/status', '/diagnostics']) expect(await own(tail), kind + tail).not.toContain('PLAYME');
    }
  });
  it('the live drop-down follows the same rule', async () => {
    for (const s of h.db.stream) if (s.status === 'LIVE') s.muxPlaybackId = 'PLAYME';
    const preview = async (id: string) => (await call(`/api/streams/${id}/preview`, 'fan')).body;
    expect(await preview('ok_live')).toMatchObject({ show: true, url: expect.stringContaining('PLAYME') });
    expect(await preview('ok_live_PREMIUM')).toEqual({ show: true, reason: null, url: null });
    for (const id of ['blk_live', 'blkr_live']) expect(await preview(id)).toEqual({ show: false, reason: 'blocked', url: null });
    expect((await call('/api/streams/ok_live/preview')).status).toBe(401);
  });
});

describe('the viewer count', () => {
  const room = () => h.db.stream.find((s) => s.id === 'ok_live');
  it('cannot be raised on a show that is over, closed to you or missing', async () => {
    expect((await call('/api/engagement/ok_rec/join', 'fan', {})).status).toBe(409);
    expect((await call('/api/engagement/ok_live_PREMIUM/join', 'fan', {})).status).toBe(403);
    expect((await call('/api/engagement/nope/join', null, {})).status).toBe(404);
    expect(h.db.viewerSession).toEqual([]);
  });
  it('counts a person once however many screens they open, and never the host', async () => {
    const first = (await call('/api/engagement/ok_live/join', 'fan', {})).body.sessionId;
    await call('/api/engagement/ok_live/join', 'fan', {});
    await call('/api/engagement/ok_live/join', 'ok', {});
    expect(room()).toMatchObject({ viewerCount: 1, peakViewers: 1 });
    h.emits.length = 0;
    await call('/api/engagement/ok_live/leave', 'fan', { sessionId: first });
    expect(room().viewerCount).toBe(1);
    expect(h.emits).toEqual([]);
  });
  it('falls by itself when people close the app without leaving', async () => {
    const { sweepViewerCounts } = await import('../../src/services/presence');
    await call('/api/engagement/ok_live/join', 'fan', {});
    h.db.viewerSession[0].lastSeenAt = ago(120);
    await sweepViewerCounts();
    expect(room()).toMatchObject({ viewerCount: 0, peakViewers: 1 });
  });
});
