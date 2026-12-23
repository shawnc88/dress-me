import { existsSync, readFileSync, readdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { bigLeast, Counts, Director, type ShowGift } from '../../client/src/lib/spectacle/director';
import { LOOKS, MAX_PIECES, piecesOf, say, sentence } from '../../client/src/lib/spectacle/looks';
import { clearLift, current, heroPos, inFace, leaveMs, makeBox, planHero } from '../../client/src/lib/spectacle/path';
import { lifts } from '../../client/src/lib/touch/lift';
import { apart, drag, facing, grab, letGo, step, still, type Spin } from '../../client/src/lib/touch/spin';

const COST: Record<string, number> = { heart: 1, rose: 10, outfit: 50, spotlight: 200, fireworks: 300, crown: 500, halo: 750, diamond: 1000 };
let n = 0;
const gift = (type: string, who = 'ava', count = 1, total = COST[type] * count): ShowGift => ({ id: `g${++n}`, type, who, giver: who, count, total });
const runTo = (d: Director, from: number, to: number, each?: (t: number) => void) => { for (let t = from; t <= to; t += 16) { d.tick(t); each?.(t); } };

describe('what plays when', () => {
  it('a big gift in the middle of 500 hearts starts at once', () => {
    const d = new Director();
    for (let i = 0; i < 500; i++) d.push(gift('heart', `p${i % 40}`), 1000 + i * 4);
    d.push(gift('diamond', 'nia'), 3004);
    expect(d.current).toMatchObject({ big: true, start: 3004, gift: { type: 'diamond' } });
  });
  it('ten different big gifts all play, none dropped, dearest first, the last within ten seconds', () => {
    const d = new Director(), seen: { who: string; total: number; at: number }[] = [];
    for (let i = 0; i < 10; i++) d.push(gift('crown', `p${i}`, 1, 300 + ((i * 7) % 10) * 50), 0);
    runTo(d, 0, 40_000, (t) => { const c = d.current; if (c && !seen.some((s) => s.who === c.gift.who)) seen.push({ who: c.gift.who, total: c.gift.total, at: t }); });
    expect(seen).toHaveLength(10);
    const rest = seen.slice(1).map((s) => s.total);
    expect(rest).toEqual([...rest].sort((a, b) => b - a));
    seen.slice(1).forEach((s, i) => expect(s.at - seen[i].at).toBeGreaterThanOrEqual(884));
    expect(seen[9].at).toBeLessThan(10_000);
    expect(bigLeast(1)).toBe(1600);
  });
  it('hidden with big gifts waiting: every one plays once back, the interrupted one too, none twice', () => {
    const d = new Director(), first = ['a', 'b', 'c', 'd', 'e'].map((w) => gift('crown', w));
    first.forEach((g) => d.push(g, 0));
    runTo(d, 0, 200);
    const kept = d.park(200);
    expect(d.busy).toBe(false);
    expect(kept.map((g) => g.who).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    d.resume(kept, 5000);
    d.push(gift('diamond', 'nia'), 5000);
    expect(d.push(first[2], 5001)).toBeNull();
    const seen: string[] = [];
    runTo(d, 5000, 40_000, () => { const c = d.current; if (c && seen[seen.length - 1] !== c.gift.who) seen.push(c.gift.who); });
    expect([...seen].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'nia']);
  });
  it('a gift already leaving when the app is hidden does not play again', () => {
    const d = new Director();
    d.push(gift('crown'), 0);
    expect(d.park(d.current!.leave + 1)).toEqual([]);
  });
  it('a replayed gift stays until it is closed', () => {
    const d = new Director(); d.stay = true;
    d.push(gift('heart', 'replay', 1, 0), 0);
    runTo(d, 0, 60_000);
    expect(d.current!.gift.type).toBe('heart');
  });
  it('the same gift told twice plays once', () => {
    const d = new Director(), g = gift('crown');
    expect(d.push(g, 0)).not.toBeNull();
    expect(d.push(g, 10)).toBeNull();
    expect(d.current!.count).toBe(1);
  });
  it('a run from one person adds up, and ends within nine seconds', () => {
    const d = new Director();
    for (let i = 0; i < 6; i++) d.push(gift('crown'), i * 1000);
    expect(d.acts).toHaveLength(1);
    expect(d.current!.count).toBe(6);
    expect(d.current!.end).toBeLessThanOrEqual(9000);
  });
  it('small gifts wait their turn, and past four still show', () => {
    const d = new Director();
    d.push(gift('rose'), 0);
    const also = ['outfit', 'spotlight', 'outfit', 'spotlight', 'outfit'].map((t, i) => d.push(gift(t, `q${i}`), 10));
    expect(also.map((a) => a!.rise)).toEqual([false, false, false, false, true]);
    expect(also.every((a) => a!.pill)).toBe(true);
    d.tick(1300);
    expect(d.current!.gift.type).toBe('outfit');
  });
  it('a finger holds a gift for four seconds at most', () => {
    const d = new Director();
    d.push(gift('crown'), 0);
    const end = d.current!.end; let k = 0;
    while (d.hold(d.current!.key, 16)) k += 16;
    expect(k).toBeLessThanOrEqual(4016);
    expect(d.current!.end - end).toBe(k);
  });
  it('counts are exact: 1, 10 and 99 make 110', () => {
    const c = new Counts();
    [1, 10, 99].forEach((q, i) => c.add(gift('heart', 'ava', q), i * 500, true));
    for (let t = 1000; t < 4500; t += 16) c.tick(t);
    expect(c.exact('ava', 'heart')).toBe(110);
    expect(c.rows[0].count).toBe(110);
  });
});

describe('where it goes', () => {
  const boxes = [[390, 528, 0], [390, 575, 47], [375, 351, 0], [375, 223, 0], [390, 400, 0]].map(([w, e, s]) => makeBox(w, e, s));
  it('never through the face or the header, whatever the giver, picture and moment', () => {
    for (const b of boxes) for (const kind of ['lead', 'small', 'drop', 'big'] as const) for (const x of [42, 170, 300]) for (const quick of [false, true]) for (const raise of [0, kind === 'big' ? 40 : 8]) { // raised: the banner is on the picture
      const p = planHero(b, kind, { x, up: 1700, raise }), leave = p.inMs + 1500;
      for (let t = 0; t < leave + leaveMs(p, quick); t += 16) {
        const at = heroPos(p, t, leave, quick);
        if (at.alpha <= 0) continue;
        expect(inFace(b, at), `${kind} ${b.W}x${b.E} ${t}`).toBe(false);
        expect(at.y).toBeGreaterThan(b.T);
      }
      expect(heroPos(p, leave + leaveMs(p, quick) + 1, leave, quick).phase).toBe('gone');
    }
  });
  it('on the practice stage a gift always has a place to stop, notch or not', () => {
    for (const w of [320, 390, 430]) for (const e of [200, 230, 260]) for (const kind of ['lead', 'small', 'drop', 'big'] as const) {
      const b = makeBox(w, e, 59, false, 0), p = planHero(b, kind, { up: 1700, raise: kind === 'big' ? 40 : 8, grow: 1.15 });
      expect(clearLift(b, p.at, p.size, []), `${kind} ${w}x${e}`).toBe(0);
    }
  });
  it('the river stays at the right edge', () => {
    for (const b of boxes) for (let y = b.T; y < b.E; y += 5) for (let t = 0; t < 3200; t += 200) expect(current(b, y, t)).toBeGreaterThan(b.W * 0.7);
  });
  it('moves up off a control, and does not stop when there is no clear place', () => {
    const b = boxes[0], p = planHero(b, 'big', { up: 1000 });
    expect(clearLift(b, p.at, p.size, [])).toBe(0);
    expect(clearLift(b, p.at, p.size, [{ left: 330, top: 470, right: 374, bottom: 514 }])).toBeGreaterThan(0);
    expect(clearLift(b, p.at, p.size, [{ left: 0, top: 60, right: 390, bottom: 520 }])).toBeNull();
  });
});

describe('how it looks and reads', () => {
  it('never more than the cap', () => { for (const id of Object.keys(LOOKS)) for (const c of [1, 10, 99]) expect(piecesOf(id, c)).toBeLessThanOrEqual(MAX_PIECES); });
  it('a dearer gift lasts longer', () => { const ms = Object.keys(COST).map((id) => LOOKS[id].ms); expect(ms).toEqual([...ms].sort((a, b) => a - b)); });
  it('says who gave what to whom', () => {
    const words = (id: string, c: number, a = 'Ava', b = 'Theo') => sentence(say(id, c, a, b));
    expect([words('heart', 1), words('heart', 10), words('rose', 1), words('outfit', 10), words('spotlight', 1), words('fireworks', 10), words('crown', 1), words('halo', 10), words('diamond', 1, 'You'), words('halo', 1, 'Ava', 'you')]).toEqual([
      'Ava sent Theo a Heart', 'Ava sent Theo 10 Hearts', 'Ava gave Theo a Rose', 'Ava gave Theo 10 Stars', 'Ava put a Spotlight on Theo', 'Ava lit 10 Fireworks for Theo', 'Ava gave Theo a Crown', 'Ava put 10 Halos on Theo', 'You gave Theo a Diamond', 'Ava put a Halo on you',
    ]);
  });
});

describe('turning', () => {
  const settle = (s: Spin) => { let ms = 0; while (s.mode !== 'sway' && ms < 12_000) { step(s, 16, true); ms += 16; } return ms; };
  it('sways by itself, both ways, from the picture\'s own angle', () => {
    const s = still(), xs: number[] = [];
    for (let i = 0; i < 700; i++) { step(s, 16, true); xs.push(facing(s.q).x); }
    expect(Math.abs(xs[0])).toBeLessThan(0.02);
    expect(Math.max(...xs)).toBeGreaterThan(0.45);
    expect(Math.min(...xs)).toBeLessThan(-0.45);
  });
  it.each([['up', 0, -140, 0, -1.5], ['down', 0, 140, 0, 1.5], ['sideways', 160, 0, 2.5, 0], ['upside down', 0, -300, 0, 0]])('%s: follows the finger, coasts, and eases back', (_n, dx, dy, vx, vy) => {
    const s = still();
    for (let i = 0; i < 80; i++) step(s, 16, true);
    const before = [...s.q] as Spin['q'];
    grab(s); for (let i = 1; i <= 10; i++) drag(s, (dx * i) / 10, (dy * i) / 10);
    expect(apart(before, s.q)).toBeGreaterThan(60);
    letGo(s, vx, vy);
    expect(Math.hypot(s.wx, s.wy)).toBeLessThanOrEqual(2.41);
    expect(settle(s)).toBeLessThan(6000);
    expect(Math.abs(facing(s.q).x)).toBeLessThan(0.56);
  });
  it('a flick makes it faster, a held finger slows it', () => {
    const s = still(); grab(s); drag(s, 20, 0); letGo(s, 1, 0); const v = s.wy;
    grab(s); for (let i = 0; i < 10; i++) step(s, 16, true);
    expect(s.wy).toBeLessThan(v * 0.4);
    grab(s); drag(s, 20, 0); letGo(s, 1, 0);
    expect(s.wy).toBeGreaterThan(v);
  });
  it('every gift gets a table of its own, so one picked after another is never left with neither picture nor model', () => {
    expect(readFileSync(resolve(__dirname, '../../client/src/components/touch/GiftTurntable.tsx'), 'utf8')).toContain('<Table key={p.giftId}');
  });
  it('comes off the table past 48 px straight up, not before and not sideways', () => {
    expect([lifts(0, -47), lifts(0, -49), lifts(60, -49), lifts(0, 80)]).toEqual([false, true, false, false]);
  });
});

describe('the show can never send, buy, count or make a sound', () => {
  const src = resolve(__dirname, '../../client/src'), seen = new Set<string>();
  const banned = /giftSend|useSendGuard|pendingGift|giftIap|lib\/pools|utils\/api$|utils\/socket|BuyCoinsModal|giftSounds|GlbGiftStage/;
  const walk = (file: string, via: string[]) => {
    if (seen.has(file)) return; seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(/^(?:import|export)(?! type)[^'"]*?from ['"]([^'"]+)['"]|import\(['"]([^'"]+)['"]\)/gm)) {
      const to = m[1] ?? m[2];
      if (!/^[.@]\/|^\.\./.test(to)) continue;
      if (/glb\/stageStore$/.test(to)) { // the older 3D stage: the touch pieces may ask if it is open, and nothing else
        const text = readFileSync(file, 'utf8').replace(/^import .*stageStore';$/m, '');
        const asks = text.replace(/useStageStore\(selectStageActive\)|selectStageActive\(useStageStore\.getState\(\)\)/g, '');
        expect(asks).not.toBe(text);
        expect(asks).not.toMatch(/useStageStore|playGift|playEntrance|playMoney/);
        continue;
      }
      expect(banned.test(to), [...via, file, to].map((x) => x.replace(src, '')).join(' > ')).toBe(false);
      const base = to.startsWith('@/') ? join(src, to.slice(2)) : resolve(dirname(file), to);
      const hit = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((e) => base + e).find((p) => /\.tsx?$/.test(p) && existsSync(p));
      if (hit) walk(hit, [...via, file]);
    }
  };
  it('follows every import', () => {
    for (const dir of ['components/spectacle', 'lib/spectacle', 'lib/spectacle/fx']) for (const f of readdirSync(join(src, dir))) if (/\.tsx?$/.test(f)) walk(join(src, dir, f), []);
    expect(seen.size).toBeGreaterThan(20);
  });
});
