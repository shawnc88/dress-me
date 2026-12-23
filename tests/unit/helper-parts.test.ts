import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }));
import { canTalk } from '../../client/src/lib/helper/speech';
import { answer } from '../../client/src/lib/helper/talk';
import { asReading, type Understood } from '../../client/src/lib/helper/understood';
import { withoutBirthDate } from '../../server/src/config/sentry';

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 390.0',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  androidView: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/x; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0',
};
const w = (ua: string, more: object = {}) => canTalk({ native: false, api: true, standalone: false, ua, ...more });

describe('our own microphone button', () => {
  it('only where the browser really can', () => {
    expect([UA.iphoneSafari, UA.macSafari, UA.chrome, UA.android].map((u) => w(u))).toEqual([true, true, true, true]);
    expect([UA.iphoneApp, UA.iphoneChrome, UA.instagram, UA.androidView, UA.firefox].map((u) => w(u))).toEqual([false, false, false, false, false]);
  });
  it('never in our phone app, on the home screen of an iPhone, or without the API', () => {
    expect(w(UA.iphoneSafari, { native: true })).toBe(false);
    expect(w(UA.android, { native: true })).toBe(false);
    expect(w(UA.iphoneSafari, { standalone: true })).toBe(false);
    expect(w(UA.macSafari, { touchMac: true, standalone: true })).toBe(false);
    expect(w(UA.chrome, { api: false })).toBe(false);
  });
});

describe("the second reader's answer", () => {
  const now = new Date(2026, 11, 23, 14, 10);
  const turn = (u: Understood | null) => answer(asReading(u), now, { locale: 'en-US' }).turn as any;
  const s = { intent: 'schedule', title: 'Nails', date: '2026-12-25', time: '20:00', halfSaid: true, weekly: false } as const;
  it('goes through the same questions and the same card', () => {
    expect(turn(s)).toMatchObject({ kind: 'schedule', title: 'Nails', at: new Date(2026, 11, 25, 20).getTime() });
    expect(turn({ ...s, time: '08:00', halfSaid: false })).toMatchObject({ kind: 'ask', want: 'half' });
    expect(turn({ ...s, date: null })).toMatchObject({ kind: 'ask', want: 'day' });
    expect(turn({ ...s, title: '' })).toMatchObject({ kind: 'ask', want: 'title' });
    expect(turn({ ...s, date: '2026-12-23', time: '09:00' })).toMatchObject({ kind: 'ask', want: 'day' }); // already gone
    expect(turn({ intent: 'golive', title: '' })).toMatchObject({ kind: 'golive' });
    expect(turn({ intent: 'earned', period: null })).toMatchObject({ kind: 'ask', want: 'period' });
    expect(turn({ intent: 'need', gift: 'rose', dollars: 50 })).toMatchObject({ kind: 'need', gift: 'rose', dollars: 50 });
  });
  it('nothing, or something else, is "I can\'t do that yet"', () => {
    expect(turn(null)).toMatchObject({ kind: 'no', examples: true });
    expect(turn({ intent: 'other' })).toMatchObject({ kind: 'no', examples: true });
  });
});

it('what is said to the helper stays out of error reports', () => {
  const event = withoutBirthDate({ request: { url: 'https://api.test/api/helper/read', data: { words: 'secret' } } });
  expect(JSON.stringify(event)).not.toContain('secret');
});
