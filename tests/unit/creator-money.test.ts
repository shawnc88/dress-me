import { describe, expect, it } from 'vitest';
import { moneyOf } from '../../client/src/lib/creatorMoney';

describe('moneyOf', () => {
  it('splits a balance into what can be taken out and what is on hold', () => {
    expect(moneyOf({ balance: 4200, heldThreads: 1200, payoutRate: 210 }))
      .toEqual({ held: 1200, available: 3000, rate: 210, availableUsd: '14.29', heldUsd: '5.71' });
  });
  it('never holds more than there is', () => {
    expect(moneyOf({ balance: 500, heldThreads: 900, payoutRate: 210 })).toMatchObject({ held: 500, available: 0, availableUsd: '0.00' });
  });
  it('treats a missing hold as none', () => {
    expect(moneyOf({ balance: 210, payoutRate: 210 })).toMatchObject({ held: 0, available: 210, availableUsd: '1.00' });
  });
});
