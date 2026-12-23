import { createRequire } from 'module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../src/config/env';
import {
  egressIsStuck, findLayoutPage, generateGuestToken, generatePublisherToken, peopleInRoom, removeFromRoom, showsGuests, startRtmpEgress,
} from '../../src/services/streaming/livekit';

// The real SDK runs; only the network answers are made up.
const jwt = createRequire(import.meta.url)('jsonwebtoken');
const PAGE = 'https://app.test/egress';
const asked: { url: string; body: any }[] = [];
let answer: (url: string) => Response | Promise<Response>;
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const running = (customBaseUrl?: string, status = 'EGRESS_ACTIVE') =>
  json({ items: [{ egress_id: 'e', status, room_composite: { room_name: 'r', layout: 'grid', ...(customBaseUrl ? { custom_base_url: customBaseUrl } : {}) } }] });

beforeEach(() => {
  Object.assign(env, {
    LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32), LIVEKIT_WS_URL: 'wss://lk.test', CLIENT_URL: 'https://app.test', BROADCAST_LAYOUT: 'page',
  });
  asked.length = 0;
  vi.stubGlobal('fetch', async (url: URL | string, init?: RequestInit) => {
    asked.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return answer(String(url));
  });
});
afterEach(() => vi.unstubAllGlobals());

it('the host hears guests, sends camera and mic only, and is marked as the host', async () => {
  const pass = jwt.decode(await generatePublisherToken('r', 'maya', 'Maya'));
  expect(pass.video).toMatchObject({ room: 'r', canSubscribe: true, canPublishSources: ['camera', 'microphone'] });
  expect(JSON.parse(pass.metadata)).toEqual({ role: 'host' });
});

describe('the layout page', () => {
  it('is used only when it answers with our mark', async () => {
    answer = () => new Response('<meta name="bwm-broadcast-layout">');
    expect(await findLayoutPage()).toBe(PAGE);
    answer = () => new Response('<h1>Some other page</h1>');
    expect(await findLayoutPage()).toBeNull();
    answer = () => new Response('bwm-broadcast-layout', { status: 404 });
    expect(await findLayoutPage()).toBeNull();
    answer = () => { throw new Error('timeout'); };
    expect(await findLayoutPage()).toBeNull();
  });

  it('is not even asked for when switched off, or on a local address', async () => {
    answer = () => new Response('bwm-broadcast-layout');
    for (const off of [' Grid ', 'grid', '', 'pgae']) {
      env.BROADCAST_LAYOUT = off;
      expect(await findLayoutPage()).toBeNull();
    }
    env.BROADCAST_LAYOUT = 'page';
    env.CLIENT_URL = 'http://localhost:3000';
    expect(await findLayoutPage()).toBeNull();
    expect(asked).toEqual([]);
  });

  it('goes to the recorder, and is left out for the built-in grid', async () => {
    answer = () => json({ egress_id: 'e' });
    await startRtmpEgress('r', 'rtmp://x', 'key', PAGE);
    await startRtmpEgress('r', 'rtmp://x', 'key');
    expect(asked.map((a) => a.body.customBaseUrl ?? a.body.custom_base_url)).toEqual([PAGE, undefined]);
  });

  it('tells a show drawn by it from one that is not', async () => {
    answer = () => running(PAGE);
    expect(await showsGuests('r')).toBe(true);
    answer = () => running();
    expect(await showsGuests('r')).toBe(false);
    answer = () => json({ items: [] });
    expect(await showsGuests('r')).toBe(false);
    answer = () => json({ msg: 'no' }, 500);
    await expect(showsGuests('r')).rejects.toThrow();
  });

  it('counts as stuck only when it never started; an unclear answer is not', async () => {
    answer = () => running(PAGE, 'EGRESS_STARTING');
    expect(await egressIsStuck('e')).toBe(true);
    answer = () => running(PAGE);
    expect(await egressIsStuck('e')).toBe(false);
    answer = () => json({}, 500);
    expect(await egressIsStuck('e')).toBe(false);
  });
});

describe('who is in the room', () => {
  it('leaves out the recorder: removing it would end the show', async () => {
    answer = () => json({ participants: [
      { identity: 'maya' }, { identity: 'tom', kind: 'STANDARD' }, { identity: 'EG_1', kind: 'EGRESS' },
      { identity: 'EG_old', permission: { recorder: true, hidden: true } }, { identity: 'gone', state: 'DISCONNECTED' },
    ] });
    expect(await peopleInRoom('r')).toEqual(['maya', 'tom']);
  });

  it('taking someone off ends the passes they hold, and a new invite still works', async () => {
    answer = () => json({});
    const old = jwt.decode(await generateGuestToken('r', 'tom', 'Tom'));
    vi.useFakeTimers({ now: Date.now() + 5000, toFake: ['Date'] });
    try {
      expect(await removeFromRoom('r', 'tom')).toBe(true);
      const { revokeTokenTs } = asked[0].body;
      expect(old.nbf).toBeLessThan(Number(revokeTokenTs)); // LiveKit refuses passes from before this
      expect(jwt.decode(await generateGuestToken('r', 'tom', 'Tom')).nbf).toBeGreaterThanOrEqual(Number(revokeTokenTs));
    } finally { vi.useRealTimers(); }
  });

  it('no room is nobody; no answer is unknown', async () => {
    answer = () => json({ code: 'not_found', msg: 'x' }, 404);
    expect(await peopleInRoom('r')).toEqual([]);
    expect(await removeFromRoom('r', 'tom')).toBe(true);
    answer = () => json({ code: 'unavailable', msg: 'x' }, 503);
    expect(await peopleInRoom('r')).toBeNull();
    expect(await removeFromRoom('r', 'tom')).toBe(false);
  });
});
