// @vitest-environment jsdom
import { act, createElement, type ComponentType } from '../../client/node_modules/react';
import { createRoot, type Root } from '../../client/node_modules/react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The birth date question on the real screens, with the server and the camera as stand-ins.
type Reply = [status: number, body: unknown] | 'lost';
const h = vi.hoisted(() => ({
  calls: [] as string[],
  as: [] as (string | null)[], // the sign-in each call was made with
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
const { BirthdayPrompt } = await import('../../client/src/components/age/BirthdayPrompt');
const { default: Signup } = await import('../../client/src/pages/auth/signup');
const { useAuthStore } = await import('../../client/src/store/authStore');
const { SuiteInviteModal } = await import('../../client/src/components/suite/SuiteInviteModal');
const { default: GoLive } = await import('../../client/src/pages/dashboard/go-live');
const { default: ClosedPage } = await import('../../client/src/pages/closed');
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
const YES = /Yes, that's right/;
/** Under 18 it takes two: the date is right, and so the account closes. */
const yesClose = async () => { await tap(YES); await tap('Close my account'); };
const BACK = 'Go back and fix the date';
const CLOSED: Reply = [403, { error: { message: 'closed', code: 'ACCOUNT_CLOSED' } }];
const asked = () => text().includes("When's your birthday?");
const sent = (what: string) => h.calls.filter((c) => c.startsWith(what));

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  h.calls = [];
  h.as = [];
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
    h.as.push(new Headers(init.headers).get('Authorization'));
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

  it.each([[502, { error: {} }], [404, { error: { message: 'Not found' } }], [500, { error: { message: 'Internal server error' } }]])('a %s is said in plain words', async (code, body) => {
    h.replies = { 'POST /api/age': [code, body], 'GET /api/age': status('not_given') };
    await openSheet();
    await yesClose();
    expect(text()).toContain("That didn't save. Try again.");
    expect(text()).not.toMatch(/Request failed|\b[45]\d\d\b|Not found|Internal/);
  });

  it.each([['2012', 'Change it'], ['2023', 'Change it'], ['1992', "Yes, that's right"]])('%s: the main button is "%s"', async (year, main) => {
    await open(BirthDateSheet, { step: 'ask', onClose: () => {}, onDone: done });
    await fill(year);
    expect([...document.querySelectorAll('.q-btn-gold')].map((b) => b.textContent)).toEqual([main]);
  });

  it("the server's own words about a wrong date are kept, back on the form", async () => {
    h.replies = { 'POST /api/age': [400, { error: { message: "That date doesn't look right.", code: 'BIRTH_DATE_INVALID' } }] };
    await openSheet();
    await yesClose();
    expect(asked()).toBe(true);
    expect(text()).toContain("That date doesn't look right.");
    await type(field('Year'), '1982'); // being put right, so it is no longer said
    expect(text()).not.toContain("That date doesn't look right.");
  });

  it('when only the reply is lost, the saved answer is found and shown', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': status('under_18') };
    await openSheet();
    await yesClose();
    expect(text()).toContain("You can't go live yet");
    expect(text()).not.toContain("didn't save");
  });

  it('with no connection at all it does not claim to know, and looks again before a change', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': 'lost' };
    await openSheet();
    await yesClose();
    expect(text()).toContain("We couldn't tell if that saved.");
    await tap(BACK);
    expect(asked()).toBe(false);
    h.replies['GET /api/age'] = status('under_18');
    await tap(BACK);
    expect(text()).toContain("You can't go live yet");
    expect(sent('POST /api/age')).toHaveLength(1);
  });

  it('nothing saved: it can be changed', async () => {
    h.replies = { 'POST /api/age': 'lost', 'GET /api/age': ['lost', status('not_given')] };
    await openSheet();
    await yesClose();
    await tap(BACK);
    expect(asked()).toBe(true);
    h.replies['POST /api/age'] = status('adult');
    await fill('1982');
    await tap(YES);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('the keyboard keeps its place after "Change it" and on the under-18 screen', async () => {
    h.replies = { 'POST /api/age': status('under_18'), 'GET /api/age': status('under_18') };
    await openSheet();
    await tap('Change it');
    expect(document.activeElement).toBe(field('Month'));
    await tap('Next');
    await tap(YES);
    expect(document.activeElement?.textContent).toContain('Your birthday: July 4, 2012');
    await tap(BACK);
    expect(document.activeElement).toBe(field('Month'));
    await tap('Next');
    await yesClose();
    expect(document.activeElement?.textContent).toContain('You need to be 18');
  });
});

describe('a date under 18', () => {
  const closed = vi.fn();
  beforeEach(() => { closed.mockClear(); sessionStorage.clear(); window.addEventListener('bwm:account-closed', closed); });
  afterEach(() => window.removeEventListener('bwm:account-closed', closed));

  it('says the age and that the account closes, asks twice, and only then sends it', async () => {
    h.replies = { 'POST /api/age': status('under_18'), 'GET /api/age': CLOSED };
    await open(BirthDateSheet, { step: 'ask', onClose: () => {}, onDone: () => {} });
    await fill('2012');
    expect(text()).toMatch(/That makes you 1\d\./);
    expect(text()).toContain('Be With Me is for people 18 and over. If this date is right, your account will close.');
    await tap(YES);
    expect(text()).toContain('Close your account?');
    expect([...document.querySelectorAll('.q-btn-gold')].map((b) => b.textContent)).toEqual([BACK]);
    expect(h.calls).toEqual([]);
    await tap('Close my account');
    expect(JSON.parse(sent('POST /api/age')[0].slice('POST /api/age'.length))).toMatchObject({ year: 2012, sure: true, closes: true });
    expect(closed).toHaveBeenCalled();
    expect(sessionStorage.getItem('bwm:closed-pass')).toBe('t'); // to delete it with, on the page that follows
  });

  it('going back sends nothing, and an adult date never says "closes"', async () => {
    h.replies = { 'POST /api/age': status('adult') };
    await open(BirthDateSheet, { step: 'ask', onClose: () => {}, onDone: () => {} });
    await fill('2012');
    await tap(YES);
    await tap(BACK);
    await fill('1992');
    expect(text()).not.toContain('will close');
    await tap(YES);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).not.toContain('closes');
    expect(closed).not.toHaveBeenCalled();
  });

  it('when the server counts them younger than this phone does, they are told before it is sent again', async () => {
    h.replies = { 'POST /api/age': [400, { closes: true, error: { message: 'x', code: 'BIRTH_DATE_INVALID' } }] };
    await open(BirthDateSheet, { step: 'ask', onClose: () => {}, onDone: () => {} });
    await fill('1992');
    await tap(YES);
    expect(text()).toContain('your account will close');
    await tap(YES);
    expect(text()).toContain('Close your account?');
    expect(sent('POST /api/age')).toHaveLength(1);
  });

  it('an owner is warned before a date that closes an account, and told when one opens it', async () => {
    const save = vi.fn(async () => {});
    const form = (closes: boolean) => ({ step: 'ask', onClose: () => {}, onDone: () => {}, correct: { name: 'Sam', closed: closes, save } });
    await open(BirthDateSheet, form(false));
    await fill('2012');
    expect(text()).toContain('saving it closes their account');
    expect([...document.querySelectorAll('.q-btn-gold')].map((b) => b.textContent)).toEqual(['Change it']);
    await tap('Close account');
    expect(save).toHaveBeenLastCalledWith({ year: 2012, month: 7, day: 4 }, true);
    await act(async () => root.unmount());
    root = createRoot(box);
    await open(BirthDateSheet, form(true));
    await fill('1992');
    expect(text()).toContain('their account opens again');
    await tap(YES);
    expect(save).toHaveBeenLastCalledWith({ year: 1992, month: 7, day: 4 }, false);
  });

  it('any refused request says the account is closed, whoever asked', async () => {
    h.replies = { 'GET /api/anything': CLOSED, 'GET /api/other': NEEDED };
    const { apiFetch, fetchWithTimeout } = await import('../../client/src/utils/api');
    await expect(apiFetch('/api/other')).rejects.toMatchObject({ code: 'BIRTH_DATE_NEEDED' });
    expect(closed).not.toHaveBeenCalled();
    await expect(apiFetch('/api/anything')).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
    expect((await (await fetchWithTimeout('http://x/api/anything', { headers: { Authorization: 'Bearer t' } })).json()).error.code).toBe('ACCOUNT_CLOSED'); // still readable
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('a late answer about somebody signed in here before leaves the person signed in now alone', async () => {
    const { apiFetch } = await import('../../client/src/utils/api');
    const { accountIsClosed } = await import('../../client/src/lib/closedAccount');
    h.replies = { 'GET /api/anything': CLOSED, 'GET /api/auth/me': CLOSED };
    localStorage.setItem('token', 'old');
    const late = [apiFetch('/api/anything').catch(() => {}), useAuthStore.getState().fetchMe()];
    localStorage.setItem('token', 'new');
    await Promise.all(late);
    accountIsClosed('old'); // the same news over the old socket
    expect(closed).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('new');
    expect(sessionStorage.getItem('bwm:closed-pass')).toBeNull();
  });

  it('logging in to a closed account says so even where someone else was signed in, and the next sign-in forgets it', async () => {
    h.replies = { 'POST /api/auth/login': [403, { pass: 'pass', error: { message: 'closed', code: 'ACCOUNT_CLOSED' } }] };
    await expect(useAuthStore.getState().login('a@b.test', 'x')).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('bwm:closed-pass')).toBe('pass');
    h.replies = { 'POST /api/auth/login': [200, { token: 'new', user: { id: 'b' } }] };
    await useAuthStore.getState().login('b@b.test', 'x');
    expect(sessionStorage.getItem('bwm:closed-pass')).toBeNull();
  });
});

describe('the closed page', () => {
  const DELETE = 'DELETE /api/users/me';
  const show = async (pass?: string) => {
    localStorage.clear();
    sessionStorage.clear();
    if (pass) sessionStorage.setItem('bwm:closed-pass', pass);
    await open(ClosedPage);
  };
  it('says why, how to write in, and lets them delete the account after asking once more', async () => {
    h.replies = { [DELETE]: [200, { deleted: true }] };
    await show('pass');
    expect(text()).toContain('Be With Me is for people 18 and over');
    expect(document.querySelector('a[href^="mailto:support@bewithme.live"]')).toBeTruthy();
    await tap('Delete account');
    expect(h.calls).toEqual([]);
    await tap('Delete');
    expect(sent(DELETE)).toHaveLength(1);
    expect(h.as).toEqual(['Bearer pass']);
    expect(text()).toContain('Your account is deleted');
    expect(sessionStorage.getItem('bwm:closed-pass')).toBeNull();
  });
  it('deletes only the closed account, even when somebody else signs in on this browser meanwhile', async () => {
    h.replies = { [DELETE]: [200, { deleted: true }] };
    await show('pass');
    await tap('Delete account');
    localStorage.setItem('token', 'somebody-else');
    await tap('Delete');
    expect(h.as[h.calls.findIndex((c) => c.startsWith(DELETE))]).toBe('Bearer pass');
    expect(localStorage.getItem('token')).toBe('somebody-else');
  });
  it('is not shown to someone who is signed in: opened with Back, or left open while another tab signs in', async () => {
    h.router.replace = vi.fn();
    await show('pass');
    expect(h.router.replace).not.toHaveBeenCalled();
    localStorage.setItem('token', 'somebody-else');
    await act(async () => { window.dispatchEvent(new Event('storage')); });
    expect(h.router.replace).toHaveBeenCalledWith('/');
    expect(text()).not.toContain('This account is closed');
    expect(sessionStorage.getItem('bwm:closed-pass')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(box);
    sessionStorage.setItem('bwm:closed-pass', 'pass');
    await open(ClosedPage);
    expect(h.router.replace).toHaveBeenCalledTimes(2);
    expect(button('Delete account')).toBeUndefined();
  });
  it('without a pass, or with one that ran out, it asks them to log in first', async () => {
    await show();
    expect(button('Delete account')).toBeUndefined();
    expect(document.querySelector('a[href="/auth/login"]')).toBeTruthy();
    await act(async () => root.unmount());
    root = createRoot(box);
    h.replies = { [DELETE]: [401, { error: { message: 'Invalid or expired token' } }] };
    await show('old');
    await tap('Delete account');
    await tap('Delete');
    expect(text()).toContain('Log in again');
    expect(document.querySelector('a[href="/auth/login"]')).toBeTruthy();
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

  it('closes for good for an owner who once answered under 18', async () => {
    h.replies = { [RESPOND]: [NEEDED, [400, { error: { message: 'This invite has ended.' } }]], 'POST /api/age': status('under_18'), 'GET /api/age': status('under_18') };
    await invited();
    await tap('Join');
    await fill('2012');
    await yesClose();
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

describe('signing up', () => {
  const REGISTER = 'POST /api/auth/register';
  const signUp = async (year: string) => {
    localStorage.clear();
    await open(Signup);
    for (const [label, v] of [['Name', 'Sam'], ['Username', 'sam_test'], ['Email', 'sam@test.local'], ['Password', 'long-enough']]) await type(field(label), v);
    await birthday(year);
    await act(async () => { document.getElementById('agree')!.click(); });
    await tap('Sign up');
  };
  const birthday = async (year: string) => {
    await type(field('Month'), '7'); await type(field('Day'), '4'); await type(field('Year'), year);
  };
  beforeEach(() => { h.replies[REGISTER] = [201, { user: { id: 'u1' }, token: 't' }]; });

  it('sends the birthday with the account and asks nothing more', async () => {
    await signUp('1992');
    expect(text()).toContain('That makes you');
    expect(JSON.parse(sent(REGISTER)[0].slice(REGISTER.length))).toMatchObject({ birthDate: { year: 1992, month: 7, day: 4, sure: true } });
  });
  it('shows a wrong year for what it is, and lets it be put right', async () => {
    await signUp('2023');
    expect(text()).toContain('Check the year');
    expect(sent(REGISTER)).toEqual([]);
    await tap('Change it');
    await birthday('1992');
    await tap('Sign up');
    expect(sent(REGISTER)).toHaveLength(1);
  });
  it('under 18: sends nothing, says so kindly, and remembers for a day', async () => {
    await signUp('2012');
    await tap(/Yes, that's right/);
    expect(text()).toContain('for people 18 and over');
    expect(sent(REGISTER)).toEqual([]);
    expect(JSON.stringify({ ...localStorage })).not.toContain('2012');
    await act(async () => root.unmount());
    root = createRoot(box);
    await open(Signup);
    expect(text()).toContain('for people 18 and over');
    localStorage.setItem('bwm:under-18', String(Date.now() - 25 * 60 * 60 * 1000));
    await act(async () => root.unmount());
    root = createRoot(box);
    await open(Signup);
    expect(text()).toContain('Create your account');
  });
  it('says the same when it is the server that refuses', async () => {
    h.replies[REGISTER] = [403, { error: { message: 'no', code: 'UNDER_18' } }];
    await signUp('1992');
    expect(text()).toContain('for people 18 and over');
  });
});

describe('opening the app', () => {
  const AGE = 'GET /api/age';
  let n = 0;
  const openApp = async (pathname = '/', reply: Reply = [200, { status: 'not_given', onAir: false }]) => {
    h.router.pathname = pathname;
    h.replies[AGE] = reply;
    useAuthStore.setState({ user: { id: `person${++n}` } as any });
    await open(BirthdayPrompt);
  };
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  // Slides still running are let finish: a frame lost with the clock would stop every later one.
  afterEach(async () => { await act(async () => root.unmount()); await pass(1000); vi.useRealTimers(); useAuthStore.setState({ user: null }); h.router.pathname = '/dashboard/go-live'; });

  it('asks once, and Not now is the end of it', async () => {
    await openApp();
    await pass(5000);
    expect(asked()).toBe(true);
    await tap('Not now');
    await pass(1000);
    await act(async () => root.unmount());
    root = createRoot(box);
    await open(BirthdayPrompt);
    await pass(9000);
    expect(asked()).toBe(false);
    expect(sent(AGE)).toHaveLength(1);
  });
  it.each(['/stream/[id]', '/suite/[streamId]', '/dashboard/go-live', '/auth/login', '/auth/signup', '/onboarding', '/messages/[id]', '/create'])('never on %s', async (path) => {
    await openApp(path);
    await pass(9000);
    expect(h.calls).toEqual([]);
  });
  it.each([[[200, { status: 'adult' }]], [[200, { status: 'not_given', onAir: true }]], ['lost']] as [Reply][])('stays quiet on %j', async (reply) => {
    await openApp('/', reply);
    await pass(9000);
    expect(asked()).toBe(false);
    expect(sent(AGE)).toHaveLength(1);
  });
  it.each(['data-app-prompt', 'data-live-card'])('waits for %s, but one that comes later does not take the sheet away', async (mark) => {
    const bar = document.body.appendChild(document.createElement('div'));
    bar.setAttribute(mark, 'true');
    await openApp();
    await pass(6000);
    expect(asked()).toBe(false);
    bar.remove();
    await pass(5000);
    await type(field('Year'), '19');
    document.body.appendChild(bar);
    await pass(2000);
    await wait(1000); // long enough to have slid away
    expect(asked()).toBe(true);
    expect(field('Year').value).toBe('19');
  });
  it('a tap that lands just as it rises does not count as an answer', async () => {
    await openApp();
    for (let i = 0; i < 60 && !asked(); i++) await pass(100);
    const veil = () => act(async () => { (document.querySelector('[role="dialog"]')!.previousElementSibling as HTMLElement).click(); });
    await veil();
    await pass(900);
    expect(asked()).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain(`birthday-asked:person${n}"`);
    await pass(500);
    await veil();
    expect(JSON.stringify({ ...localStorage })).toContain(`birthday-asked:person${n}"`);
  });
  it('someone under 18 is not told off for going live, which they never tried', async () => {
    h.replies['POST /api/age'] = status('under_18');
    await openApp();
    await pass(5000);
    h.replies[AGE] = status('under_18');
    await fill('2010');
    await yesClose();
    expect(text()).toContain('You can go live at 18');
    expect(text()).not.toContain("You can't go live yet");
  });
  it('waits for another sheet to close, and makes way for a call', async () => {
    const other = document.body.appendChild(document.createElement('div'));
    other.setAttribute('role', 'dialog');
    await openApp();
    await pass(6000);
    expect(asked()).toBe(false);
    other.remove();
    await pass(5000);
    expect(asked()).toBe(true);
    document.body.appendChild(other);
    await pass(1500);
    await vi.waitFor(async () => { await pass(100); expect(asked()).toBe(false); }, 4000); // it slides away
    other.remove();
    await pass(5000);
    expect(asked()).toBe(true);
  });
});
