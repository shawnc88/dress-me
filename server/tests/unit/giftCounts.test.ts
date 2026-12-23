import { describe, expect, it } from 'vitest';
import { countGifts, foldGiftRows } from '../../src/services/giftCounts';

const row = (giftType: string, threads: number, quantity = 1, poolId: string | null = null) => ({ giftType, threads, quantity, poolId });

describe('counting gifts', () => {
  it('one send of 10 Roses is 10 Roses', () => {
    expect(foldGiftRows([row('rose', 100, 10)])).toEqual([{ type: 'rose', count: 10, threads: 100 }]);
  });
  it('a club Crown paid for by four people is one Crown', () => {
    expect(foldGiftRows([125, 125, 125, 125].map((t) => row('crown', t, 1, 'p1')))).toEqual([{ type: 'crown', count: 1, threads: 500 }]);
  });
  it('adds both kinds together, most valuable first, and never works threads out from the count', () => {
    const rows = [row('rose', 95, 10), row('crown', 500), row('crown', 300, 1, 'p1'), row('crown', 200, 1, 'p1'), row('crown', 500, 1, 'p2')];
    expect(foldGiftRows(rows)).toEqual([{ type: 'crown', count: 3, threads: 1500 }, { type: 'rose', count: 10, threads: 95 }]);
    expect(countGifts(rows)).toBe(13);
  });
  it('nothing is nothing', () => { expect(foldGiftRows([])).toEqual([]); });
});
