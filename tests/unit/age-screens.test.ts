// @vitest-environment jsdom
import { act, createElement, type ComponentType } from '../../client/node_modules/react';
import { createRoot, type Root } from '../../client/node_modules/react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The birth date question on the real screens, with the server and the camera as stand-ins.
type Reply = [status: number, body: unknown] | 'lost';
const h = vi.hoisted(() => ({
  calls: [] as string[],
  replies: {} as Record<string, unknown>,
  router: { pathname: '/dashboard/go-live', query: {} as Record<string, string>, isReady: true, push: () => {}, replace: () => {} } as any,
}));
vi.mock('../../client/node_modules/next/router', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/router.js', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/head', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/head.js', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../client/node_modules/next/dynamic.js', () => ({ default: () => () => null }));
vi.mock('../../client/src/components/video/DevicePreview', () => ({
  DevicePreview: ({ onReady }: { onReady: () => void }) => { setTimeout(onReady, 0); return null; },
}));
vi.mock('../../client/src/components/creator/HostRoom', () => ({ HostRoom: () => null }));
vi.mock('../../client/src/components/creator/AfterShow', () => ({ AfterShow: () => null }));

const { BirthDateSheet } = await import('../../client/src/components/age/BirthDateSheet');
const { SuiteInviteModal } = await import('../../client/src/components/suite/SuiteInviteModal');
const { default: GoLive } = await import('../../client/src/pages/dashboard/go-live');
const { default: SuitePage } = await import('../../client/src/pages/suite/[streamId]');

const NEEDED: Reply = [403, { error: { message: 'from the server', code: 'BIRTH_DATE_NEEDED' } }];
const status = (s: string): Reply => [200, { status: s }];
let root: Root;
let box: HTMLElement;

const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const open = async (what: ComponentType<any>, props: object = {}) => {
  await act(async () => { root.render(createElement(what, props)); });
  await wait();
};
const text = () => document.body.textContent ?? '';
const button = (name: string | RegExp) => [...document.querySelectorAll('button')].filter((b) => (typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''))).pop();
const tap = async (name: string | RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`No button ${name} in: ${text()}`);
  await act(async () => { b.click(); });
  await wait();
};
const field = (label: string) => document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent === label)!.htmlFor) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const fill = async (year: string) => {
  await type(field('Month'), '7');
  await type(field('Day'), '4');
  await type(field('Year'), year);
  await tap('Next');
};
const asked = () => text().includes('When were you born?');
const sent = (what: string) => h.calls.filter((c) => c.startsWith(what));

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  h.calls = [];
  h.replies = {};
  h.router.query = {};
  h.router.replace = vi.fn(({ query }: any) => { h.router.query = query; });
  localStorage.setItem('token', 't');
  window.RTCPeerConnection = function () {} as any;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as any;
  window.scrollTo = () => {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    h.calls.push(`${key} ${init.body ?? ''}`.trim());
    let reply = h.replies[key] as Reply | Reply[] | undefined;
    // A list of replies is given one by one, the last one from then on.
    if (Array.isArray(reply) && typeof reply[0] !== 'number') reply = ((reply as Reply[]).length > 1 ? (reply as Reply[]).shift() : (reply as Reply[])[0]);
    if (reply === 'lost') throw new TypeError('Failed to fetch');
    const [code, body] = (reply as [number, unknown]) ?? [404, { error: { message: 'Not found' } }];
    return new Response(JSON.stringify(body), { status: code });
  });
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('saving', () => {
  const done = vi.fn();
  const openSheet = async (extra = {}) => {
    done.mockClear();
    await open(BirthDateSheet, { step: 'ask', onClose: () => {}, onDone: done, ...extra });
    await fill('2012');
  };
  const YES = /Yes, that's right/;

  it.each([[502, { error: {} }], [404, { error: { message: 'Not found' } }], [500, { error: { message: 'Internal server error' } }]])('a %s is said in plain words', async (code, body) => {
    h.replies = { 'POST /api/age': [code, body], 'GET /api/age': status('not_given') };
    await openSheet();
    await tap(YES);
    expect(text()).toContain("That didn't save. Try again.");
    expect(text()).not.toMatch(/Request failed|\b[45]\d\d\b|Not found|Internal/);
  });

  it("the server's own words about a wrong date are kept, back on the form", async () => {
    h.replies = { 'POST /api/age': [400, { error: { message: "That date doesn't look right.", code: 'BIRTH_DATE_INVALID' } }] };
    await openSheet();
    await tap(YES);
    expect(asked()).toBe(true);
    expect(text()).toContain("That date doesn't look right.");
    await type(field('Year'), '1982'); // being put right, so it is no longer said
    expect(text()).not.toContain("That date doesn't look right.");
  });

  it('when only the reply is lost, the saved answer is found and shown', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': status('under_18') };
    await openSheet();
    await tap(YES);
    expect(text()).toContain("You can't go live yet");
    expect(text()).not.toContain("didn't save");
  });

  it('with no connection at all it does not claim to know, and looks again before a change', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': 'lost' };
    await openSheet();
    await tap(YES);
    expect(text()).toContain("We couldn't tell if that saved.");
    await tap('Change it');
    expect(asked()).toBe(false);
    h.replies['GET /api/age'] = status('under_18');
    await tap('Change it');
    expect(text()).toContain("You can't go live yet");
    expect(sent('POST /api/age')).toHaveLength(1);
  });

  it('nothing saved: it can be changed', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': ['lost', status('not_given')] };
    await openSheet();
    await tap(YES);
    await tap('Change it');
    expect(asked()).toBe(true);
    h.replies['POST /api/age'] = status('adult');
    await fill('1982');
    await tap(YES);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('the keyboard keeps its place after "Change it" and on the under-18 screen', async () => {
    h.replies = { 'POST /api/age': status('under_18') };
    await openSheet();
    await tap('Change it');
    expect(document.activeElement).toBe(field('Month'));
    await tap('Next');
    await tap(YES);
    expect(document.activeElement?.textContent).toContain('You need to be 18');
  });
});

describe('go live', () => {
  const booked = { id: 's1', title: 'Friday night', status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 5 * 60_000).toISOString(), creator: { userId: 'u1', user: { id: 'u1', username: 'a', displayName: 'A' } } };
  const page = (age: string) => {
    h.replies = {
      'GET /api/auth/me': [200, { user: { id: 'u1', username: 'a', displayName: 'A', role: 'CREATOR' } }],
      'GET /api/engagement/earnings-summary': [200, { streams: [] }],
      'GET /api/users/profile/a': [200, { user: { followerCount: 1 } }],
      'GET /api/streams': [200, { streams: [booked] }],
      'GET /api/age': status(age),
      'POST /api/age': status('adult'),
      'POST /api/livekit/token': NEEDED,
    };
  };
  const starts = () => [...sent('POST /api/livekit/token'), ...sent('POST /api/streams')];

  it('an answer from the notice does not start a show nobody asked to start', async () => {
    page('not_given');
    h.router.query = { birthday: '1' };
    await open(GoLive);
    await wait(100);
    expect(asked()).toBe(true);
    expect(document.querySelector('textarea')!.value).toBe('Friday night'); // the title fills in by itself
    await fill('1988');
    await tap(/Yes, that's right/);
    expect(sent('POST /api/age')).toHaveLength(1);
    expect(starts()).toEqual([]);
  });

  it('an answer after a refused tap on Go live carries on with it', async () => {
    page('not_given');
    await open(GoLive);
    await wait(100);
    await tap(/^Go live/);
    expect(asked()).toBe(true);
    expect(starts()).toHaveLength(1);
    await fill('1988');
    await tap(/Yes, that's right/);
    expect(starts()).toHaveLength(2);
  });

  it.each([['adult', false, false], ['under_18', false, true]])('the notice does not ask again (%s)', async (age, asks, tells) => {
    page(age);
    h.router.query = { birthday: '1', mode: 'x' };
    await open(GoLive);
    await wait(100);
    expect(asked()).toBe(asks);
    expect(text().includes("You can't go live yet")).toBe(tells);
    expect(h.router.query).toEqual({ mode: 'x' }); // and a reload asks nothing
  });
});

describe('an invite on camera', () => {
  const RESPOND = 'POST /api/streams/s1/suite/respond';
  const no = vi.fn();
  const invited = (ms = 60_000) => { no.mockClear(); return open(SuiteInviteModal, { streamId: 's1', isOpen: true, onAccept: () => {}, onDecline: () => no(), expiresAt: new Date(Date.now() + ms).toISOString() }); };

  it('closes for good after an answer under 18, which has already ended it', async () => {
    h.replies = { [RESPOND]: [NEEDED, [400, { error: { message: 'This invite has ended.' } }]], 'POST /api/age': status('under_18') };
    await invited();
    await tap('Join');
    await fill('2012');
    await tap(/Yes, that's right/);
    await tap('OK');
    expect(no).toHaveBeenCalledTimes(1);
  });

  it('"Not now" closes it even when the server says it is over', async () => {
    h.replies = { [RESPOND]: [400, { error: { message: 'This invite has ended.' } }] };
    await invited();
    await tap('Not now');
    expect(no).toHaveBeenCalledTimes(1);
  });

  it('running out during the question is said afterwards, long enough to read', async () => {
    h.replies = { [RESPOND]: NEEDED, 'POST /api/age': status('adult') };
    await invited(1500);
    await tap('Join');
    await wait(5500);
    expect(asked()).toBe(true);
    expect(no).not.toHaveBeenCalled();
    await fill('1988');
    await tap(/Yes, that's right/);
    await wait(2500);
    expect(text()).toContain('This invite has ended');
    expect(sent(RESPOND)).toHaveLength(1);
    await wait(2000);
    expect(no).toHaveBeenCalledTimes(1);
  }, 20_000);
});

it('the guest page says how to bring the question back', async () => {
  h.router.query = { streamId: 's1' };
  h.replies = { 'POST /api/streams/s1/suite/join-token': NEEDED, 'GET /api/streams/s1': [200, { stream: {} }] };
  await open(SuitePage);
  expect(asked()).toBe(true);
  expect(text()).toContain('Tap Try again to add it.');
  expect(text()).not.toContain('from the server');
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  await tap('Try again');
  expect(asked()).toBe(true);
});
