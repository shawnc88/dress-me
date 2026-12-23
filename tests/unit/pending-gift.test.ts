import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindPending, disarmPending, hasArmedGift, payPending, readPending, writePending } from '../../client/src/lib/pendingGift';
import { skipOpening } from '../../client/src/lib/recordingStill';

const arm = () => writePending({ streamId: 'room', giftType: 'crown', quantity: 1, at: Date.now(), armed: true });

describe('a gift waiting for coins', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
    arm();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('goes out only after the very checkout it was armed for', () => {
    expect(hasArmedGift('room')).toBe(false);
    bindPending('cs_1');
    for (const other of ['cs_2', '', null]) { payPending(other); expect(hasArmedGift('room')).toBe(false); }
    payPending('cs_1');
    expect(hasArmedGift('room')).toBe(true);
    expect(hasArmedGift('other')).toBe(false);
  });

  it('never matches a payment without an id when it is bound to none', () => {
    payPending(null);
    expect(hasArmedGift('room')).toBe(false);
  });

  it('is only a selection once called off, whatever is paid later', () => {
    bindPending('cs_1');
    disarmPending();
    payPending('cs_1');
    payPending();
    expect(hasArmedGift('room')).toBe(false);
    expect(readPending()).toMatchObject({ giftType: 'crown', quantity: 1, armed: false });
  });

  it('trying again at the checkout needs the new payment', () => {
    bindPending('cs_1'); payPending('cs_1'); bindPending('cs_2');
    expect(hasArmedGift('room')).toBe(false);
  });

  it('is forgotten after ten minutes', () => {
    payPending();
    expect(hasArmedGift('room')).toBe(true);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000 });
    expect(readPending()).toBeNull();
  });
});

it('a looping preview moves past the grey opening, unless the recording is too short', () => {
  const at = (currentTime: number, duration: number, start = 15) => { const v = { currentTime, duration }; skipOpening(start)({ currentTarget: v }); return v.currentTime; };
  expect(at(0.2, 90)).toBe(15);
  expect(at(16, 90)).toBe(16);
  expect(at(0.2, 18)).toBe(0.2);
  expect(at(0.2, NaN)).toBe(0.2);
  expect(at(0.2, 90, 0)).toBe(0.2);
});
