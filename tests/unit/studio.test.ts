import { describe, expect, it } from 'vitest';
import { GIFTS } from '../../client/src/lib/liveEffects/catalog';
import { GIFT_PRICE_BY_TYPE, PLUS_ONLY_GIFTS } from '../../server/src/utils/gifts';
import { countWords, piecesFor, radiusOf, roomFor, total } from '../../client/src/lib/studio/pieces';
import { countUp, type GiftTableData } from '../../client/src/lib/studio/countUp';
import { arrange } from '../../client/src/lib/studio/keys';
import { rouse, stepBalls, type Ball } from '../../client/src/lib/touch/physics';

const g = (type: string, count: number, threads = count) => ({ type, count, threads });

describe('gifts on the table', () => {
  it('one piece for each gift while they fit', () => {
    expect(piecesFor([g('rose', 2), g('crown', 1)])).toEqual([{ type: 'rose', n: 2 }, { type: 'crown', n: 1 }]);
    expect(piecesFor([])).toEqual([]);
  });
  it('never more than 16, every kind there, none above its real count', () => {
    for (const set of [[g('heart', 9000), g('crown', 1), g('halo', 2)], GIFTS.map((x, i) => g(x.id, i * 30 + 1)), [g('rose', 17)], [g('rose', 9), g('heart', 8)]]) {
      const p = piecesFor(set);
      expect(p.reduce((n, x) => n + x.n, 0)).toBe(Math.min(16, total(set)));
      set.forEach((x) => { const n = p.find((y) => y.type === x.type)!.n; expect(n).toBeGreaterThan(0); expect(n).toBeLessThanOrEqual(x.count); });
    }
  });
  it('a full table settles inside its walls', () => {
    const w = 390, floor = 210;
    const balls: Ball[] = piecesFor(GIFTS.map((x) => g(x.id, 5)), roomFor(w, 236)).flatMap((p, k) => Array.from({ length: p.n }, (_, i) => (
      { id: `${p.type}${i}`, r: radiusOf(p.type), x: 30 + ((k * 2 + i) * 61) % 330, y: 30, vx: 0, vy: 0, rot: 0 })));
    rouse(balls);
    let t = 0;
    while (stepBalls(balls, w, floor, 16) && t < 4000) t += 16;
    expect(t).toBeLessThan(4000);
    for (const b of balls) { expect(b.x - b.r).toBeGreaterThanOrEqual(-0.5); expect(b.x + b.r).toBeLessThanOrEqual(w + 0.5); expect(b.y + b.r).toBeLessThanOrEqual(floor + 0.5); }
  });
  it('says counts in words', () => {
    expect([countWords('rose', 1), countWords('rose', 20), countWords('fireworks', 3), countWords('outfit', 2)]).toEqual(['1 Rose', '20 Roses', '3 Fireworks', '2 Stars']);
  });
});

it('the price list in the app is the one the server charges by', () => {
  expect(Object.fromEntries(GIFTS.map((x) => [x.id, x.cost]))).toEqual(GIFT_PRICE_BY_TYPE);
  expect(GIFTS.filter((x) => x.plusOnly).map((x) => x.id)).toEqual(PLUS_ONLY_GIFTS);
});

describe('count it up', () => {
  const money = { balance: 2400, heldThreads: 1200, nextClearAt: null, holdDays: 14, payoutRate: 210, receivedThreads: 4200, pendingThreads: 0, paidThreads: 1800, paidOutCents: 857 };
  const d: GiftTableData = { received: [g('crown', 8, 4000), g('rose', 20, 200)], held: [g('crown', 2, 1000), g('rose', 20, 200)], money };
  it('lands held gifts, then cleared ones, and the lines add up in threads', () => {
    const c = countUp(d);
    expect(c.steps.map((s) => [s.to, s.type, s.count, s.sum])).toEqual([['held', 'crown', 2, 1000], ['held', 'rose', 20, 1200], ['cleared', 'crown', 6, 3000]]);
    expect(c.lines.map((l) => l.key)).toEqual(['sent', 'paid', 'held']);
    expect(c.lines.reduce((n, l) => n + l.threads, 0)).toBe(c.money.available);
    expect(c.money).toMatchObject({ available: 1200, availableUsd: '5.71' });
  });
  it('names a gap instead of hiding it, whichever way it goes', () => {
    for (const balance of [2000, 2600]) {
      const c = countUp({ ...d, money: { ...money, balance } });
      expect(c.lines.find((l) => l.key === 'other')!.threads).toBe(balance - 2400);
      expect(c.lines.reduce((n, l) => n + l.threads, 0)).toBe(c.money.available);
    }
  });
  it('more on hold than is left: figures only', () => {
    const c = countUp({ ...d, money: { ...money, balance: 500 } });
    expect(c.steps).toEqual([]);
    expect(c.money).toMatchObject({ held: 500, available: 0 });
    expect(c.lines.reduce((n, l) => n + l.threads, 0)).toBe(0);
  });
});

it('two keys of one color never touch, whichever optional keys are there', () => {
  const all = [['away', 'plum'], ['earnings', 'green'], ['live', 'ember'], ['recordings', 'blue'], ['thanks', 'pink'], ['tell', 'teal'], ['members', 'plum'], ['playbook', 'ember'], ['analytics', 'blue'], ['impact', 'pink']];
  for (let mask = 0; mask < 8; mask++) {
    const gone = ['away', 'live', 'thanks'].filter((_, i) => mask & (1 << i));
    const keys = arrange(all.filter(([id]) => !gone.includes(id)).map(([id, hue]) => ({ id, hue, wide: id === 'away' })));
    expect(new Set(keys.map((k) => k.id)).size).toBe(10 - gone.length);
    const cells: string[][] = []; let row: string[] = [];
    keys.forEach((k, i) => { if (k.wide || (!row.length && i === keys.length - 1)) { cells.push([k.hue, k.hue]); return; } row.push(k.hue); if (row.length === 2) { cells.push(row); row = []; } });
    cells.forEach((c, i) => {
      if (i) { expect(c[0]).not.toBe(cells[i - 1][0]); expect(c[1]).not.toBe(cells[i - 1][1]); }
    });
  }
});
