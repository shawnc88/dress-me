import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'net';

// ─── Harness ──────────────────────────────────────────────────────────────
// Two Plus perks whose rules live entirely in their handlers: the chat pin's
// one-per-UTC-day quota, and the replay shelf's locked-but-visible 403. Both
// are mounted on a real express app with Prisma, sockets and the entitlement
// check stubbed.

const h = vi.hoisted(() => ({
  caller: { userId: 'fan_1', role: 'VIEWER' },
  isPlus: vi.fn(),
  db: {
    stream: null as any,
    message: null as any,
    pinsToday: 0,
    follows: [] as Array<{ creatorId: string }>,
    featured: [] as Array<{ creatorId: string }>,
    streams: [] as any[],
    replayViews: [] as Array<{ streamId: string }>,
  },
  pinCountArgs: [] as any[],
  pinCreate: vi.fn(),
  emits: [] as Array<{ room: string; event: string; payload: any }>,
}));

vi.mock('../../src/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = h.caller;
    next();
  },
  optionalAuth: (req: any, _res: any, next: any) => {
    req.user = h.caller;
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../src/utils/prisma', () => {
  const client: any = {
    stream: {
      findUnique: vi.fn(async () => h.db.stream),
      findMany: vi.fn(async () => h.db.streams),
    },
    chatMessage: { findUnique: vi.fn(async () => h.db.message) },
    chatPin: {
      count: vi.fn(async (args: any) => {
        h.pinCountArgs.push(args);
        return h.db.pinsToday;
      }),
      create: h.pinCreate,
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      delete: vi.fn(),
    },
    user: {
      findUnique: vi.fn(async () => ({
        id: 'fan_1',
        username: 'jonah',
        displayName: 'Jonah',
        avatarUrl: 'j.jpg',
      })),
      findMany: vi.fn(async () => []),
    },
    userFollow: { findMany: vi.fn(async () => h.db.follows) },
    featuredSlot: { findMany: vi.fn(async () => h.db.featured) },
    replayView: {
      findMany: vi.fn(async () => h.db.replayViews),
      upsert: vi.fn(async () => ({ id: 'rv_1' })),
      count: vi.fn(async () => 0),
    },
    userBlock: { findMany: vi.fn(async () => []) },
    creatorProfile: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    gift: { findMany: vi.fn(async () => []) },
  };
  client.$transaction = async (fn: any) => fn(client);
  return { prisma: client };
});

vi.mock('../../src/index', () => ({
  io: {
    to: (room: string) => ({
      emit: (event: string, payload: any) => h.emits.push({ room, event, payload }),
    }),
  },
}));

vi.mock('../../src/services/plus', () => ({
  isPlus: h.isPlus,
}));

import { pinRouter } from '../../src/routes/pins';
import { replayRouter } from '../../src/routes/replays';
import { errorHandler } from '../../src/middleware/error';

let baseUrl: string;
let server: any;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/streams', pinRouter);
  app.use('/api/replays', replayRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  h.caller = { userId: 'fan_1', role: 'VIEWER' };
  h.isPlus.mockResolvedValue(true);
  h.db.stream = { id: 'stream_1', status: 'LIVE' };
  h.db.message = {
    id: 'msg_1',
    streamId: 'stream_1',
    userId: 'fan_1',
    content: 'this is the one',
    createdAt: new Date(),
    isDeleted: false,
  };
  h.db.pinsToday = 0;
  h.db.follows = [];
  h.db.featured = [];
  h.db.streams = [];
  h.db.replayViews = [];
  h.pinCountArgs.length = 0;
  h.emits.length = 0;
  h.pinCreate.mockImplementation(async ({ data }: any) => ({
    id: 'pin_1',
    createdAt: new Date(),
    ...data,
  }));
});

async function post(path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}

async function get(path: string) {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

// ─── Chat pin ─────────────────────────────────────────────────────────────

describe('POST /api/streams/:id/pin', () => {
  it('pins for 60 seconds and tells the room', async () => {
    const res = await post('/api/streams/stream_1/pin', { messageId: 'msg_1' });
    expect(res.status).toBe(201);
    expect(res.body.pin.messageId).toBe('msg_1');
    const ttl = new Date(res.body.pin.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(55_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
    expect(res.body.pinsLeftToday).toBe(0);
    expect(res.body.message.content).toBe('this is the one');

    const pinned = h.emits.filter((e) => e.event === 'chat:pinned');
    expect(pinned).toHaveLength(1);
    expect(pinned[0].room).toBe('stream:stream_1');
  });

  it('is one per member per UTC DAY — counted from UTC midnight', async () => {
    await post('/api/streams/stream_1/pin', { messageId: 'msg_1' });
    const where = h.pinCountArgs[0].where;
    expect(where.userId).toBe('fan_1');
    const since: Date = where.createdAt.gte;
    expect(since.getUTCHours()).toBe(0);
    expect(since.getUTCMinutes()).toBe(0);
    expect(since.getUTCSeconds()).toBe(0);
    const now = new Date();
    expect(since.getUTCDate()).toBe(now.getUTCDate());
  });

  it('429s with PIN_QUOTA once today’s pin is spent', async () => {
    h.db.pinsToday = 1;
    const res = await post('/api/streams/stream_1/pin', { messageId: 'msg_1' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('PIN_QUOTA');
    expect(res.body.pinsLeftToday).toBe(0);
    expect(new Date(res.body.resetsAt).getUTCHours()).toBe(0);
    expect(h.pinCreate).not.toHaveBeenCalled();
  });

  it('403s PLUS_REQUIRED for a non-member, before any quota work', async () => {
    h.isPlus.mockResolvedValue(false);
    const res = await post('/api/streams/stream_1/pin', { messageId: 'msg_1' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLUS_REQUIRED');
    expect(h.pinCountArgs).toHaveLength(0);
  });

  it('refuses someone else’s message', async () => {
    h.db.message = { ...h.db.message, userId: 'someone_else' };
    const res = await post('/api/streams/stream_1/pin', { messageId: 'msg_1' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_YOUR_MESSAGE');
  });

  it('refuses a message from another room, and a room that is not live', async () => {
    h.db.message = { ...h.db.message, streamId: 'other_stream' };
    expect((await post('/api/streams/stream_1/pin', { messageId: 'msg_1' })).status).toBe(404);

    h.db.message = { ...h.db.message, streamId: 'stream_1' };
    h.db.stream = { id: 'stream_1', status: 'ENDED' };
    expect((await post('/api/streams/stream_1/pin', { messageId: 'msg_1' })).status).toBe(400);
  });
});

// ─── Replays ──────────────────────────────────────────────────────────────

function replayStream(i: number, creatorId = 'creator_1') {
  return {
    id: `stream_${i}`,
    title: `Show ${i}`,
    endedAt: new Date(Date.now() - i * 60_000),
    thumbnailUrl: `thumb_${i}.jpg`,
    creatorId,
    replayUrl: `https://cdn/replay_${i}.m3u8`,
    creator: {
      id: creatorId,
      user: { username: 'amira', displayName: 'Amira', avatarUrl: 'a.jpg' },
    },
  };
}

describe('GET /api/replays', () => {
  beforeEach(() => {
    h.db.follows = [{ creatorId: 'creator_1' }];
    h.db.streams = Array.from({ length: 10 }, (_, i) => replayStream(i + 1));
  });

  it('403s PLUS_REQUIRED with a 6-cover preview so the shelf can stay visible', async () => {
    h.isPlus.mockResolvedValue(false);
    const res = await get('/api/replays?following=1');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLUS_REQUIRED');
    expect(Array.isArray(res.body.preview)).toBe(true);
    expect(res.body.preview).toHaveLength(6);
    expect(res.body.preview[0]).toMatchObject({
      streamId: 'stream_1',
      title: 'Show 1',
      thumbnailUrl: 'thumb_1.jpg',
    });
    expect(res.body.preview[0].creator).toMatchObject({
      creatorId: 'creator_1',
      displayName: 'Amira',
    });
    expect(typeof res.body.preview[0].endedAt).toBe('string');
    // A locked shelf must never leak the thing it is locking.
    expect(JSON.stringify(res.body.preview)).not.toContain('replay_1.m3u8');
  });

  it('returns the shelf for a member, marking what they have already opened', async () => {
    h.db.replayViews = [{ streamId: 'stream_2' }];
    const res = await get('/api/replays?following=1&limit=5');

    expect(res.status).toBe(200);
    expect(res.body.replays).toHaveLength(5);
    expect(res.body.windowDays).toBe(14);
    expect(res.body.following).toBe(true);
    expect(res.body.replays.find((r: any) => r.streamId === 'stream_2').watched).toBe(true);
    expect(res.body.replays.find((r: any) => r.streamId === 'stream_1').watched).toBe(false);
  });

  it('caps one creator at 20 items so a prolific streamer can’t own the page', async () => {
    h.db.streams = Array.from({ length: 40 }, (_, i) => replayStream(i + 1));
    const res = await get('/api/replays?limit=60');
    expect(res.body.replays).toHaveLength(20);
  });

  it('falls back to the featured shelf when following=0', async () => {
    h.db.follows = [];
    h.db.featured = [{ creatorId: 'creator_1' }];
    const res = await get('/api/replays?following=0&limit=3');
    expect(res.status).toBe(200);
    expect(res.body.following).toBe(false);
    expect(res.body.replays).toHaveLength(3);
  });

  it('is an empty shelf, not an error, when there is nobody to show', async () => {
    h.db.follows = [];
    h.db.streams = [];
    const res = await get('/api/replays');
    expect(res.status).toBe(200);
    expect(res.body.replays).toEqual([]);
  });
});
