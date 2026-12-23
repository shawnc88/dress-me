import { describe, expect, it } from 'vitest';
import { addUp, clampCount, fromGifts, setCount } from '../../client/src/lib/studio/calc';
import { GIFT_PRICE_BY_TYPE } from '../../server/src/utils/gifts';
import { CREATOR_PAYOUT_RATE, threadsToCents } from '../../server/src/utils/revenue';

describe('gift calculator', () => {
  it('20 Roses and 2 Crowns are 1,200 threads and $5.71', () => {
    expect(addUp({ rose: 20, crown: 2 }, CREATOR_PAYOUT_RATE)).toEqual({ threads: 1200, usd: '$5.71' });
  });
  it("agrees with the server's own prices and rounding, rounded once on the total", () => {
    let seed = 7;
    for (let n = 0; n < 500; n++) {
      const t = Object.fromEntries(Object.keys(GIFT_PRICE_BY_TYPE).map((id) => [id, (seed = (seed * 48271) % 2147483647) % 60]));
      const threads = Object.entries(t).reduce((s, [id, c]) => s + c * GIFT_PRICE_BY_TYPE[id], 0);
      const r = addUp(t, CREATOR_PAYOUT_RATE);
      expect(r.threads).toBe(threads);
      expect(Number(r.usd!.replace(/[$,]/g, '')) * 100).toBeCloseTo(threadsToCents(threads), 5);
    }
  });
  it('shows threads alone without a rate, and never makes one up', () => {
    expect(addUp({ rose: 1 })).toEqual({ threads: 10, usd: null });
    expect(addUp({ rose: 1 }, 0).usd).toBeNull();
  });
  it('small, empty and very large totals', () => {
    expect(addUp({ heart: 1 }, 210).usd).toBe('Under 1 cent');
    expect(addUp({}, 210).usd).toBe('$0.00');
    expect(addUp({ diamond: 9999 }, 210).usd).toBe('$47,614.29');
  });
  it('keeps each count between 0 and 9,999,999', () => {
    expect([-4, 2.9, 12_000_000, NaN].map(clampCount)).toEqual([0, 2, 9_999_999, 0]);
    expect(setCount({ rose: 1 }, 'rose', 0)).toEqual({});
  });
  it('takes thousands of real gifts in whole', () => {
    const { tally } = fromGifts([{ type: 'heart', count: 12000, threads: 12000 }, { type: 'rose', count: 10, threads: 100 }, { type: 'crown', count: 1, threads: 500 }]);
    expect(addUp(tally, 210)).toEqual({ threads: 12600, usd: '$60.00' });
  });
  it('uses real gifts and leaves out kinds with no price', () => {
    expect(fromGifts([{ type: 'rose', count: 20, threads: 200 }, { type: 'sparkle', count: 1, threads: 10 }])).toEqual({ tally: { rose: 20 }, older: 1 });
  });
});
