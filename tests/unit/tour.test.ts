import { beforeEach, describe, expect, it, vi } from 'vitest';
import { joinedAt, tourFirst, tourWatched, wantsTour } from '../../client/src/lib/tour';

const NOW = Date.UTC(2026, 11, 23, 20);
const DAY = 86_400_000;
const idFrom = (t: number) => 'c' + t.toString(36).padStart(8, '0') + '0000abcd12345678';
let store: Record<string, string>;
const signIn = (id: string) => { store.token = 't'; store.user = JSON.stringify({ id }); };

beforeEach(() => {
  store = {};
  const ls = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
  vi.stubGlobal('window', { localStorage: ls });
  vi.stubGlobal('localStorage', ls);
});

describe('who opens Home on the tour', () => {
  it('reads the join date out of a real account id', () => {
    expect(new Date(joinedAt('cmn9s3mnm000bhm7zmng826ap')!).getUTCFullYear()).toBe(2026);
    expect(joinedAt('nonsense')).toBeNull();
  });
  it('signed out: always, even after watching', () => {
    tourWatched();
    expect(wantsTour(NOW)).toBe(true);
  });
  it('new member: until watched', () => {
    signIn(idFrom(NOW - DAY));
    expect(wantsTour(NOW)).toBe(true);
    tourWatched();
    expect(wantsTour(NOW)).toBe(false);
  });
  it('a second new member on the same phone still gets it', () => {
    signIn(idFrom(NOW - DAY)); tourWatched();
    signIn(idFrom(NOW - 2 * DAY));
    expect(wantsTour(NOW)).toBe(true);
  });
  it('regular members never, nor ids that hold no date', () => {
    for (const id of [idFrom(NOW - 8 * DAY), 'cy7ivjyvjnkzr7jjnfq3nn6cz', 'odd']) { signIn(id); expect(wantsTour(NOW)).toBe(false); }
  });
  it('storage blocked: ordinary Home', () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('no'); } });
    expect(wantsTour(NOW)).toBe(false);
  });
});

it('moves the tour to the front once, and changes nothing without it', () => {
  const l = [{ id: 'a' }, { id: 't' }, { id: 'b' }];
  expect(tourFirst(l, { id: 't' }).map((i) => i.id)).toEqual(['t', 'a', 'b']);
  expect(tourFirst(l, null)).toBe(l);
});
