import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

// The chat socket: who may be in a room, and whose words reach whom.
const h = vi.hoisted(() => ({
  users: ['host', 'fan', 'dee', 'rude'].map((id) => ({ id, username: id, displayName: `${id} Lee`, avatarUrl: null, role: 'VIEWER' })),
  blocks: [] as { blockerId: string; blockedId: string }[],
  chat: [] as any[],
}));
vi.mock('../../src/utils/prisma', () => {
  const prisma: any = {
    user: { findUnique: async (a: any) => h.users.find((u) => u.id === a.where.id) ?? null, findMany: async () => [] },
    ageCheck: { findMany: async () => [] },
    stream: {
      findUnique: async (a: any) => ({ open: { streamType: 'PUBLIC' }, club: { streamType: 'PREMIUM' } } as any)[a.where.id]
        ? { streamType: a.where.id === 'open' ? 'PUBLIC' : 'PREMIUM', creatorId: 'c', creator: { userId: 'host' } } : null,
      update: async () => { throw new Error('chat must not touch the viewer count'); },
    },
    userBlock: { findMany: async (a: any) => h.blocks.filter((b) => a.where.OR.some((o: any) => Object.entries(o).every(([k, v]) => (b as any)[k] === v))) },
    chatMessage: {
      create: async (a: any) => ({ id: 'new', createdAt: new Date(), ...a.data }),
      findMany: async (a: any) => h.chat
        .filter((m) => m.isDeleted === a.where.isDeleted && !a.where.userId.notIn.includes(m.userId))
        .map((m) => ({ ...m, user: h.users.find((u) => u.id === m.userId) })),
    },
    fanSubscription: { findUnique: async () => null, findFirst: async () => null },
    fanSubGrant: { findMany: async () => [] },
  };
  return { prisma, default: prisma };
});
vi.mock('../../src/services/viewerFlair', () => ({ getViewerFlair: async () => ({ level: 0, club: false, plus: false }) }));

import { env } from '../../src/config/env';
import { readGiftLine, setupChatSocket } from '../../src/services/streaming/chat';

const sent: any[] = [];
async function connect(id: string) {
  let auth: any, onConnection: any;
  const to = (room: string) => {
    let except: string[] = [];
    const c: any = { except: (r: string[]) => { except = r; return c; }, emit: (event: string, payload: any) => sent.push({ room, event, payload, except }) };
    return c;
  };
  setupChatSocket({ use: (f: any) => { auth = f; }, on: (_: string, f: any) => { onConnection = f; }, to } as any);
  const on: Record<string, any> = {};
  const socket: any = {
    handshake: { auth: { token: jwt.sign({ userId: id }, env.JWT_SECRET) } }, connected: true, rooms: new Set<string>(),
    on: (e: string, f: any) => { on[e] = f; }, join: (r: string) => socket.rooms.add(r), leave: (r: string) => socket.rooms.delete(r),
    to, emit: (event: string, payload: any) => sent.push({ self: id, event, payload }),
  };
  await new Promise<void>((ok, no) => auth(socket, (e: any) => (e ? no(e) : ok())));
  onConnection(socket);
  return { socket, on };
}
beforeEach(() => { sent.length = 0; h.blocks.length = 0; h.chat.length = 0; });

describe('room chat', () => {
  it('lets people in quietly: no announcement, no change to the count', async () => {
    const { socket, on } = await connect('fan');
    await on['join-stream']('open');
    expect(socket.rooms.has('stream:open')).toBe(true);
    await on['leave-stream']('open');
    await on['disconnect']();
    expect(sent).toEqual([]);
  });
  it('keeps out anyone the host blocked, and non-members of a members-only show', async () => {
    h.blocks.push({ blockerId: 'host', blockedId: 'rude' });
    for (const [who, room] of [['rude', 'open'], ['fan', 'club']]) {
      const { socket, on } = await connect(who);
      await on['join-stream'](room);
      await on['chat-message']({ streamId: room, content: 'hello' });
      await on['chat-sync'](room);
      expect(socket.rooms.has(`stream:${room}`)).toBe(false);
    }
    expect(sent.map((s) => s.event)).toEqual(['message-blocked', 'message-blocked']);
    const { socket, on } = await connect('host');
    await on['join-stream']('club');
    expect(socket.rooms.has('stream:club')).toBe(true);
  });
  it('does not carry words between two people who blocked each other', async () => {
    h.blocks.push({ blockerId: 'dee', blockedId: 'fan' });
    const { on } = await connect('fan');
    await on['chat-message']({ streamId: 'open', content: 'hi' });
    expect(sent[0]).toMatchObject({ event: 'new-message', except: ['user:dee'] });
    for (const [id, userId, isDeleted] of [['1', 'dee', false], ['2', 'rude', false], ['3', 'rude', true]])
      h.chat.push({ id, userId, isDeleted, type: 'TEXT', content: 'x', createdAt: new Date() });
    await on['chat-sync']('open');
    expect(sent[1].payload.map((m: any) => m.id)).toEqual(['2']);
  });
  it('history says what was sent the way the live event does', () => {
    expect(readGiftLine('Nina Lee sent heart (1 threads)', 'Nina Lee')).toEqual({ giftType: 'heart', quantity: 1, threads: 1, content: '' });
    expect(readGiftLine('I sent you sent crown x3 (1500 threads): well: done', 'I sent you')).toEqual({ giftType: 'crown', quantity: 3, threads: 1500, content: 'well: done' });
    expect(readGiftLine('something else', 'Nina')).toEqual({});
  });
});
