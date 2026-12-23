import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Keeping a camera out of a call: the requests LiveKit gets, and what its answers mean.
describe('what LiveKit is asked for', () => {
  const asked: { url: string; body: any }[] = [];
  let answer: () => Response;
  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal('fetch', async (url: any, init: any) => { asked.push({ url: String(url), body: JSON.parse(init.body) }); return answer(); });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const json = (body: object, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const load = async () => {
    const { env } = await import('../../server/src/config/env');
    Object.assign(env, { LIVEKIT_WS_URL: 'wss://livekit.test', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 'unit-test-secret-at-least-32-chars-long' });
    return import('../../server/src/services/streaming/livekit');
  };

  it('microphone only, and a failure is said out loud', async () => {
    const { allowMicOnly } = await load();
    answer = json({ identity: 'u' });
    expect(await allowMicOnly('r', 'u')).toBe(true);
    expect(asked[0].url).toContain('UpdateParticipant');
    expect(asked[0].body.permission).toMatchObject({ canPublish: true, canSubscribe: true, canPublishSources: ['MICROPHONE'] });
    answer = json({ code: 'not_found', msg: 'gone' }, 404);
    expect(await allowMicOnly('r', 'u')).toBe(false);
  });

  it('knows a camera from a microphone, and "no idea" from "no"', async () => {
    const { callHasCamera } = await load();
    const people = (type: string) => json({ participants: [{ identity: 'u', tracks: [{ sid: 't', type }] }] });
    answer = people('AUDIO');
    expect(await callHasCamera('r')).toBe(false);
    answer = people('VIDEO');
    expect(await callHasCamera('r')).toBe(true);
    answer = json({ code: 'permission_denied', msg: 'no' }, 403);
    expect(await callHasCamera('r')).toBeNull();
  });
});
