import { readFileSync } from 'fs';
import { createServer, type AddressInfo, type Socket } from 'net';
import { createECDH, randomBytes } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Did a phone really ring? Apple and the browser push service are both stubbed.
const h = vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = 'public';
  process.env.VAPID_PRIVATE_KEY = 'private';
  process.env.APNS_KEY = 'key';
  process.env.APNS_KEY_ID = 'id';
  process.env.APNS_TEAM_ID = 'team';
  return { phones: [] as any[], browsers: [] as any[], apple: vi.fn(), web: vi.fn() };
});
vi.mock('../../server/node_modules/web-push', () => ({ default: { setVapidDetails: () => {}, sendNotification: h.web } }));
vi.mock('../../server/node_modules/@parse/node-apn', () => ({
  default: { Provider: class { send = h.apple; }, Notification: class {} },
}));
vi.mock('../../server/src/services/email', () => ({ sendModerationAlert: async () => {} }));
vi.mock('../../server/src/utils/prisma', () => ({
  prisma: {
    ageCheck: { findMany: async () => [] },
    user: { findMany: async () => [] },
    pushDevice: { findMany: async () => h.phones, updateMany: async () => ({}) },
    pushSubscription: { findMany: async () => h.browsers, delete: async () => ({}) },
  },
}));
const { ringUser, RING_LIMIT_MS, WEB_PUSH_LIMIT_MS } = await import('../../server/src/services/pushNotifications');

beforeEach(() => {
  h.phones = [];
  h.browsers = [];
  h.apple.mockReset().mockResolvedValue({ sent: [{}], failed: [] });
  h.web.mockReset().mockResolvedValue({});
});

describe('ringUser', () => {
  const ring = () => ringUser('u', { title: 't', body: 'b', url: '/stream/s' });
  it('is true when an iPhone or a browser took it', async () => {
    h.phones = [{ pushToken: 'a' }];
    expect(await ring()).toBe(true);
    h.phones = [];
    h.browsers = [{ id: '1', endpoint: 'e' }];
    expect(await ring()).toBe(true);
  });
  it('is false with no device, a dead device, or a failed send', async () => {
    expect(await ring()).toBe(false);
    h.phones = [{ pushToken: 'a' }];
    h.browsers = [{ id: '1', endpoint: 'e' }];
    h.apple.mockResolvedValue({ sent: [], failed: [{ device: 'a', response: { reason: 'Unregistered' } }] });
    h.web.mockRejectedValue({ statusCode: 410 });
    expect(await ring()).toBe(false);
    h.apple.mockRejectedValue(new Error('offline'));
    expect(await ring()).toBe(false);
  });
  it('is true when one of several devices took it', async () => {
    h.phones = [{ pushToken: 'a' }];
    h.browsers = [{ id: '1', endpoint: 'e' }, { id: '2', endpoint: 'f' }];
    h.apple.mockResolvedValue({ sent: [], failed: [{ device: 'a', response: { reason: 'Unregistered' } }] });
    h.web.mockRejectedValueOnce({ statusCode: 410 });
    expect(await ring()).toBe(true);
  });
});

describe('a device that never answers', () => {
  afterEach(() => { vi.useRealTimers(); });
  const ring = () => ringUser('u', { title: 't', body: 'b' });

  it('is given up on, really closed, and did not ring', async () => {
    const real = (await vi.importActual<any>('../../server/node_modules/web-push')).default;
    const vapid = real.generateVAPIDKeys();
    real.setVapidDetails('mailto:a@test.local', vapid.publicKey, vapid.privateKey);
    h.web.mockImplementation(real.sendNotification.bind(real));
    // Takes the connection and says nothing, on this machine only.
    const open = new Set<Socket>();
    const silent = createServer((s) => { open.add(s); s.resume(); s.on('error', () => {}); s.on('close', () => open.delete(s)); });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    const key = createECDH('prime256v1');
    h.browsers = [{ id: '1', endpoint: `https://127.0.0.1:${(silent.address() as AddressInfo).port}/x`, p256dh: key.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') }];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const rang = ring();
    while (open.size === 0) await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(WEB_PUSH_LIMIT_MS - 1);
    await new Promise((r) => setImmediate(r));
    expect(open.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await rang).toBe(false);
    while (open.size > 0) await new Promise((r) => setImmediate(r));
    silent.close();
  });

  it('does not stop another device from counting, Apple included', async () => {
    h.phones = [{ pushToken: 'a' }];
    h.browsers = [{ id: '1', endpoint: 'e' }];
    h.apple.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    const rang = ring();
    await vi.advanceTimersByTimeAsync(RING_LIMIT_MS);
    expect(await rang).toBe(true);
    h.web.mockRejectedValue(new Error('no'));
    const silent = ring();
    await vi.advanceTimersByTimeAsync(RING_LIMIT_MS);
    expect(await silent).toBe(false);
  });
});

describe('playbook reminders', () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  it('are gone: no sender, no timer. The weekly plan itself stays.', () => {
    for (const file of ['server/src/index.ts', 'server/src/services/smartPush.ts']) {
      expect(read(file)).not.toMatch(/PlaybookReminder|GoalReminder|playbook_|weekly goal/i);
    }
    expect(read('server/src/index.ts')).toContain("app.use('/api/creators/playbook', playbookRouter)");
    expect(read('client/src/pages/dashboard/playbook.tsx').length).toBeGreaterThan(0);
  });
});
