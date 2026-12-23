import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/utils/api', () => api);
import { myHearts, saveHeart } from '../../client/src/lib/myHearts';

describe('saving a heart on a server that only toggles', () => {
  let server: boolean;
  let token = 0;
  beforeEach(() => {
    server = false;
    const now = `t${++token}`;
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', { getItem: () => now });
    api.apiFetch.mockReset().mockImplementation(async () => { await new Promise((r) => setTimeout(r, 2)); server = !server; return { liked: server }; });
  });
  it('quick taps go one at a time and end on the last one', async () => {
    for (const n of [1, 2, 5]) {
      const start = server;
      let last = start;
      const all = Array.from({ length: n }, () => saveHeart('streams', 'a', (last = !last)));
      expect(new Set(await Promise.all(all))).toEqual(new Set([last]));
      expect(server).toBe(last);
    }
  });
  it('a heart given elsewhere is kept, not taken back', async () => {
    server = true;
    expect(await saveHeart('reels', 'b', true)).toBe(true);
    expect(server).toBe(true);
  });
  it('a refusal answers what was true before, and is remembered', async () => {
    api.apiFetch.mockRejectedValue(new Error('403'));
    expect(await saveHeart('streams', 'c', true)).toBe(false);
    expect(myHearts().c).toBe(false);
  });
});
