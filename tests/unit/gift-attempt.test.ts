import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};
/** A fresh copy of the module, as after a page reload. Session storage survives it. */
const load = async () => { vi.resetModules(); return import('../../client/src/lib/giftAttempt'); };

describe('one press of Send, one attempt id', () => {
  beforeEach(() => { store.clear(); vi.useRealTimers(); vi.stubGlobal('sessionStorage', storage); });

  it('keeps the id while the answer is unknown, also across a reload', async () => {
    let m = await load();
    const key = m.attemptKey('room', 'rose', 1);
    const id = m.attemptFor(key);
    expect(id.length).toBeGreaterThanOrEqual(8);
    expect(m.attemptFor(key)).toBe(id);
    m = await load();
    expect(m.attemptFor(key)).toBe(id);
  });

  it('gives a new id after an answer, and to another gift, amount or person', async () => {
    const m = await load();
    const key = m.attemptKey('room', 'rose', 1);
    const id = m.attemptFor(key);
    for (const other of [['room', 'heart', 1], ['room', 'rose', 10], ['room2', 'rose', 1]] as const)
      expect(m.attemptFor(m.attemptKey(...other))).not.toBe(id);
    m.settleAttempt(key, id);
    const next = m.attemptFor(key);
    expect(next).not.toBe(id);
    m.settleAttempt(key, id); // a late answer to the old one
    expect(m.attemptFor(key)).toBe(next);
  });

  it('works when the browser refuses storage, and lets go after 10 minutes', async () => {
    const no = () => { throw new Error('denied'); };
    vi.stubGlobal('sessionStorage', { getItem: no, setItem: no, removeItem: no });
    vi.useFakeTimers();
    const m = await load();
    const id = m.attemptFor('k');
    expect(m.attemptFor('k')).toBe(id);
    vi.advanceTimersByTime(11 * 60_000);
    expect(m.attemptFor('k')).not.toBe(id);
  });

  it('counts a refusal as an answer, and a server error or timeout as none', async () => {
    const { isAnswer } = await load();
    expect([200, 400, 402, 403, 409, 429].every(isAnswer)).toBe(true);
    expect([408, 500, 502, 503, 504].some(isAnswer)).toBe(false);
  });
});
