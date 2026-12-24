// @vitest-environment jsdom
import { act, createElement } from '../../client/node_modules/react';
import { createRoot, type Root } from '../../client/node_modules/react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Earnings page with the ID check on and off, the server as a stand-in.
const h = vi.hoisted(() => ({
  router: { pathname: '/dashboard/earnings', query: {}, isReady: true, push: () => {}, replace: () => {} } as any,
}));
vi.mock('../../client/node_modules/next/router', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/router.js', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/head', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/head.js', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../client/node_modules/next/dynamic.js', () => ({ default: () => () => null }));
vi.mock('../../client/src/components/layout/Layout', () => ({ Layout: ({ children }: any) => children }));
vi.mock('../../client/src/components/studio/useGiftTable', () => ({ useGiftTable: () => ({ data: null, load: () => {}, retry: () => {} }) }));

const { default: Earnings } = await import('../../client/src/pages/dashboard/earnings');
const { default: AdminPayouts } = await import('../../client/src/pages/admin/payouts');

let root: Root;
let calls: string[] = [];
let idCheck: any;
let refreshed: any;
let request: [number, any];
const PAID = { requests: [], savedMethod: null, savedHandle: null, balance: 5250, payoutRate: 210, heldThreads: 0, withdrawable: 5250 };
const NEEDED: [number, any] = [403, { error: { code: 'ID_CHECK_NEEDED', message: 'from the server' } }];
const check = (state: string, reason: string | null = null, triesLeft = 3) => ({ state, reason, triesLeft });

const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const open = async () => { await act(async () => { root.render(createElement(Earnings)); }); await wait(); };
const text = () => document.body.textContent ?? '';
const button = (name: RegExp) => [...document.querySelectorAll('button')].filter((b) => name.test(b.textContent ?? '')).pop();
const tap = async (name: RegExp) => { await act(async () => { button(name)!.click(); }); await wait(); };
const field = () => document.querySelector<HTMLInputElement>('.input-field')!;
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
  field().dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  calls = [];
  idCheck = refreshed = undefined;
  request = [200, { success: true }];
  localStorage.setItem('token', 't');
  localStorage.setItem('user', JSON.stringify({ id: 'me', username: 'me' }));
  sessionStorage.clear();
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as any;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://x').pathname}`;
    calls.push(key);
    const [status, body] = ({
      'GET /api/threads/payouts': [200, { ...PAID, ...(idCheck && { idCheck }) }],
      'POST /api/threads/payout-check/refresh': [200, { idCheck: refreshed ?? idCheck ?? null }],
      'POST /api/threads/payout-check/start': [503, { error: { message: 'x' } }],
      'POST /api/threads/request-payout': request,
      'GET /api/engagement/earnings-summary': [200, { summary: { totalNetUsd: 0 }, streams: [] }],
    } as Record<string, [number, any]>)[key] ?? [404, {}];
    return new Response(JSON.stringify(body), { status });
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Earnings with the ID check', () => {
  it('off: says nothing about ID and asks for the payout as before', async () => {
    await open();
    expect(text()).not.toMatch(/\bID\b|Stripe/);
    await type('me@wise.test');
    await tap(/Pay me \$25\.00/);
    expect(text()).toContain('We have your request.');
    expect(calls.some((c) => c.includes('payout-check'))).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('asks first, says what happens, and keeps what was typed until the payout is asked for', async () => {
    idCheck = check('needed');
    request = NEEDED;
    await open();
    expect(text()).toContain('We check your ID once before we pay you.');
    await type('me@wise.test');
    await tap(/Pay me/);
    for (const words of ['photo of your government ID and a selfie', 'We keep only the result', 'Privacy page', 'support@bewithme.live']) expect(text()).toContain(words);
    expect(text()).not.toContain('from the server');
    await tap(/I agree/);
    expect(text()).toContain("The ID check didn't open. Your money is safe.");

    // Back from Stripe: a new page, and the result has not reached our server by itself.
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    root = createRoot(document.body.appendChild(document.createElement('div')));
    idCheck = check('open');
    refreshed = check('passed');
    request = [200, { success: true }];
    await open();
    expect(text()).toContain('Your ID is checked');
    expect(field().value).toBe('me@wise.test');
    await tap(/Pay me/);
    expect(sessionStorage.getItem('payoutDraft')).toBeNull();
  });

  it("does not show one person's typing to another", async () => {
    sessionStorage.setItem('payoutDraft', JSON.stringify({ method: 'bank', handle: 'IBAN 1', userId: 'someone' }));
    idCheck = check('passed');
    await open();
    expect(field().value).toBe('');
    expect(text()).not.toContain('Your ID is checked');
  });

  it.each([
    ['failed', 'selfie_face_mismatch', "couldn't match your selfie", true],
    ['failed', 'something_new', "The check didn't work this time", true],
    ['processing', null, 'Stripe is checking your ID', false],
    ['no_tries', 'document_expired', 'it may not be your fault', false],
    ['full', null, "It's not about you", false],
    ['refused', 'under_18', 'You need to be 18 or over to be paid', false],
    ['refused', 'under_supported_age', "couldn't check your ID because of your age", false],
  ])('%s (%s) is said in plain words', async (state, reason, words, mayAsk) => {
    idCheck = check(state, reason, 1);
    await open();
    expect(text()).toContain(words);
    if (reason) expect(text()).not.toContain(reason);
    expect(!!button(/Pay me/)).toBe(mayAsk);
    if (['no_tries', 'full', 'refused'].includes(state)) expect(document.querySelector('a.q-btn[href="mailto:support@bewithme.live"]')).toBeTruthy();
  });

  it.each([
    ['consent_declined', "You said no to Stripe's check"],
    ['country_not_supported', 'Have an ID from another country?'],
  ])('%s is not counted against them or sent straight into the same wall', async (reason, words) => {
    idCheck = check('failed', reason, 2);
    await open();
    expect(text()).toContain(words);
    expect(text()).not.toMatch(/tries left|try again/);
    expect(text()).toContain('support@bewithme.live');
    if (reason === 'consent_declined') expect(text()).not.toContain("didn't go through");
  });

  it('shows the owner that an account is closed next to its ID check, and offers no mark by hand for it', async () => {
    const idCheck = { status: 'not_checked', at: null, by: null, ageRead: false };
    const person = { username: 'kim', displayName: 'Kim' };
    let closed = true;
    localStorage.setItem('user', JSON.stringify({ id: 'me', username: 'me', role: 'ADMIN' }));
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.endsWith('/api/admin/payouts')
      ? { idCheckOn: true, pendingTotalCents: 2000, requests: [{ id: 'p', status: 'PENDING', amountCents: 2000, threads: 4200, method: 'wise', handle: 'x', createdAt: new Date().toISOString(), creator: { ...person, email: 'e', closed }, idCheck }] }
      : { creatorId: 'c', ...person, ...(closed && { closed }), idCheck })));
    await act(async () => { root.render(createElement(AdminPayouts)); });
    await wait();
    expect(text()).toContain('Account closed');
    expect(text()).toContain('ID not checked');

    const name = document.querySelector<HTMLInputElement>('#id-check-name')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'kim');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tap(/^Find$/);
    expect(text()).toContain('Correct the birthday under Users');
    expect(button(/Mark as checked by hand/)).toBeUndefined();
    closed = false;
    await tap(/^Find$/);
    expect(button(/Mark as checked by hand/)).toBeTruthy();
  });
});
