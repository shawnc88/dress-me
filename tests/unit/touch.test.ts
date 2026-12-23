import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VelocityTracker } from '../../client/src/lib/touch/velocity';
import { decay, pickCorner, rouse, rubber, stepBalls, stepSpring, clampDt, type Ball } from '../../client/src/lib/touch/physics';
import { RESTING, reduce, throwAllowed, type SendResult, type ThrowEvent, type ThrowState } from '../../client/src/lib/touch/sendMachine';
import { postGift } from '../../client/src/lib/giftSend';
import { SendGuard, guardFor, type SendAttempt } from '../../client/src/lib/touch/useSendGuard';
import { acquire, release } from '../../client/src/lib/touch/gestureLock';

const quote = { giftId: 'crown', label: 'Crown', quantity: 1, total: 500 };
const LINE = 300;
const play = (events: ThrowEvent[], from: ThrowState = RESTING) => {
  let s = from, sends = 0;
  for (const e of events) { const r = reduce(s, e); s = r.state; if (r.send) sends++; }
  return { s, sends };
};
const lift: ThrowEvent = { type: 'lift', quote, y: 450, lineY: LINE };
const move = (y: number): ThrowEvent => ({ type: 'move', y, lineY: LINE });
const frames = (y: number, from: number, ms: number, step = 16): ThrowEvent[] =>
  Array.from({ length: Math.ceil(ms / step) + 1 }, (_, i) => ({ type: 'frame', y, lineY: LINE, t: from + i * step }));
const painted: ThrowEvent = { type: 'painted', arm: 1 };
const up = (y: number, vy = 0): ThrowEvent => ({ type: 'release', y, lineY: LINE, vy });
const arming = [lift, move(270), ...frames(270, 0, 144)];
const armed = [...arming, painted, ...frames(270, 160, 176)];

describe('throw to send', () => {
  it('sends once when armed, and never twice', () => {
    expect(play([...armed, up(270)]).sends).toBe(1);
    expect(play([...armed, up(270), up(270)]).sends).toBe(1);
  });
  it('a flick below the line, or a fast one through it, sends nothing', () => {
    expect(play([lift, move(400), up(400, -3)]).sends).toBe(0);
    expect(play([lift, move(100), up(50, -3)])).toMatchObject({ sends: 0, s: { phase: 'missed' } });
  });
  it('less than 24 px above the line never arms', () => {
    expect(play([lift, ...frames(277, 0, 900)]).s.phase).toBe('lifted');
  });
  it('pointer moves alone never arm it', () => {
    expect(play([lift, ...Array.from({ length: 50 }, () => move(200))]).s.phase).toBe('lifted');
  });
  it('armed but not painted, or painted for too short a time, sends nothing', () => {
    expect(play([...arming, up(270)]).sends).toBe(0);
    expect(play([...arming, ...frames(270, 160, 900), up(270)]).sends).toBe(0);
    expect(play([...arming, painted, ...frames(270, 160, 96), up(270)]).sends).toBe(0);
    expect(play([...arming, { type: 'painted', arm: 9 }, ...frames(270, 160, 900), up(270)]).sends).toBe(0);
  });
  it('a stalled frame never counts as time past the line or time seen', () => {
    expect(play([lift, ...frames(270, 0, 16), ...frames(270, 276, 0), up(270)]).sends).toBe(0);
    expect(play([lift, ...frames(270, 0, 16), ...frames(270, 276, 0)]).s.phase).toBe('lifted');
    expect(play([...arming, painted, ...frames(270, 160, 16), ...frames(270, 436, 0), up(270)]).sends).toBe(0);
  });
  it('a gift that starts above the line cannot be thrown until it has been below it', () => {
    const high: ThrowEvent = { ...lift, y: 280 } as ThrowEvent;
    expect(play([high, ...frames(260, 0, 900), painted, ...frames(260, 916, 300), up(260)]).sends).toBe(0);
    expect(play([high, move(330), ...frames(260, 0, 300), painted, ...frames(260, 310, 300), up(260)]).sends).toBe(1);
  });
  it('dragging back, falling fast, cancelling or a price change sends nothing', () => {
    expect(play([...armed, move(301), up(301)]).sends).toBe(0);
    expect(play([...armed, move(301), move(270), up(270)]).sends).toBe(0);
    expect(play([...armed, up(270, 0.4)]).sends).toBe(0);
    expect(play([...armed, { type: 'cancel' }, up(200)]).sends).toBe(0);
    expect(play([...armed, { type: 'quote', quote: { ...quote, total: 600 } }, up(200)]).sends).toBe(0);
    expect(play([...armed, { type: 'quote', quote: null }, up(200)]).sends).toBe(0);
  });
  it('limits', () => {
    expect(throwAllowed(quote, 500)).toBe(true);
    expect(throwAllowed(quote, 499)).toBe(false);
    expect(throwAllowed({ ...quote, total: 1001 }, 9999)).toBe(false);
    expect(throwAllowed({ ...quote, total: 11, quantity: 11 }, 9999)).toBe(false);
  });
});

describe('send guard', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const after = (ms: number, r: SendResult) => vi.fn((_a: SendAttempt) => new Promise<SendResult>((ok) => setTimeout(() => ok(r), ms)));

  it.each([0, 60, 150, 700])('taps every 100 ms with a %i ms reply send once', async (ms) => {
    const g = new SendGuard(), onSend = after(ms, 'sent');
    for (let i = 0; i < 9; i++) { g.run(quote, onSend); await tick(100); }
    expect(onSend).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(g.get()).toMatchObject({ locked: false, pending: null, result: null, warning: null });
  });
  it('an unknown result keeps its attempt id for the retry, and only an answer ends it', async () => {
    const g = new SendGuard();
    const first = after(10, 'unknown'), second = after(10, 'unknown'), third = after(10, 'sent'), fourth = after(10, 'sent');
    for (const f of [first, second, third, fourth]) { g.run(quote, f); await tick(2000); }
    const id = (f: typeof first) => f.mock.calls[0][0].attemptId;
    expect(id(second)).toBe(id(first)); expect(id(third)).toBe(id(first)); expect(id(fourth)).not.toBe(id(first));
  });
  it('dismissing the warning keeps the id; another gift, amount or price gets its own', async () => {
    const g = new SendGuard(), a = after(1, 'unknown'), b = after(1, 'sent'), c = after(1, 'sent');
    g.run(quote, a); await tick(2000);
    expect(g.get().warning).toEqual(quote);
    g.dismiss(); expect(g.get().warning).toBeNull();
    g.run({ ...quote, quantity: 2, total: 1000 }, b); await tick(2000);
    g.run(quote, c); await tick(2000);
    expect(b.mock.calls[0][0].attemptId).not.toBe(a.mock.calls[0][0].attemptId);
    expect(c.mock.calls[0][0].attemptId).toBe(a.mock.calls[0][0].attemptId);
  });
  it('the lock and the running send belong to the recipient, not to the component', () => {
    const f = after(5000, 'sent');
    expect(guardFor('room-1').run(quote, f)).toBe(true);
    expect(guardFor('room-1').run(quote, f)).toBe(false);
    expect(guardFor('room-1').get().pending).toEqual(quote);
    expect(guardFor('room-2').get().locked).toBe(false);
  });
  it('the warning survives other sends and their timers', async () => {
    const g = new SendGuard();
    g.run(quote, after(1, 'unknown')); await tick(1500);
    g.run({ ...quote, giftId: 'rose', total: 10 }, after(1, 'sent')); await tick(5000);
    g.clearResult();
    expect(g.get().warning).toEqual(quote);
  });
  it('a throw or rejection is unknown, not failed', async () => {
    const g = new SendGuard(), res = vi.fn();
    g.run(quote, async () => { throw new Error('net'); }, res); await tick(1);
    expect(res).toHaveBeenCalledWith('unknown'); expect(g.get().warning).toEqual(quote);
  });
  it('a timeout warns but stays locked, and the late reply is shown', async () => {
    const g = new SendGuard(100), res = vi.fn(), onSend = after(400, 'sent');
    g.run(quote, onSend, res); await tick(101);
    expect(res).toHaveBeenLastCalledWith('unknown');
    expect(g.get()).toMatchObject({ slow: true, locked: true, warning: quote });
    expect(g.run(quote, onSend)).toBe(false);
    await tick(300);
    expect(res).toHaveBeenLastCalledWith('sent');
    expect(g.get()).toMatchObject({ slow: false, warning: null, result: { kind: 'sent' } });
    await tick(1000); expect(g.get().locked).toBe(false); expect(onSend).toHaveBeenCalledTimes(1);
  });
});

describe('gift request', () => {
  const quote = { giftId: 'rose', label: 'Rose', quantity: 1, total: 10 };
  const body = { giftType: 'rose', attemptId: 'attempt-1' };
  const answer = (status: number, data: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(data), { status }));
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it.each([[200, 'sent'], [402, 'failed'], [403, 'failed'], [409, 'failed'], [408, 'unknown'], [500, 'unknown'], [502, 'unknown']])('%i is %s', async (status, result) => {
    vi.stubGlobal('fetch', answer(status));
    expect((await postGift(body, 't')).result).toBe(result);
  });
  it('a lost line is unknown, and a silent one is given up on as unknown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect((await postGift(body, 't')).result).toBe('unknown');
    vi.stubGlobal('fetch', vi.fn((_u: string, o: RequestInit) => new Promise((_r, no) => { o.signal!.addEventListener('abort', () => no(new Error('aborted'))); })));
    expect((await postGift(body, 't', 5)).result).toBe('unknown');
  });
});

describe('unconfirmed gifts are remembered on the device', () => {
  const star = { giftId: 'outfit', label: 'Star', quantity: 1, total: 50 }, rose = { giftId: 'rose', label: 'Rose', quantity: 1, total: 10 };
  const signIn = (userId: string) => localStorage.setItem('token', `x.${btoa(JSON.stringify({ userId }))}.x`);
  /** A page load: every module starts again, only the device's storage is kept. */
  const reload = async () => { vi.resetModules(); return (await import('../../client/src/lib/touch/useSendGuard')).guardFor; };
  const send = async (g: SendGuard, q: typeof star, r: SendResult) => {
    let id = '';
    expect(g.run(q, async (a) => { id = a.attemptId; return r; }, undefined, 250)).toBe(true);
    await vi.advanceTimersByTimeAsync(260);
    return id;
  };
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
    vi.useFakeTimers();
    signIn('fan-1');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('a refused retry does not end an attempt that may have been charged', async () => {
    const g = (await reload())('room');
    const first = await send(g, star, 'unknown');
    expect(await send(g, star, 'failed')).toBe(first);
    expect(g.get().warning).toEqual(star);
    expect(g.get().result).toBeNull();
    expect(await send(g, star, 'sent')).toBe(first);
    expect(g.get().warning).toBeNull();
    expect(await send(g, star, 'sent')).not.toBe(first);
  });
  it('a first try that is refused leaves nothing behind', async () => {
    const g = (await reload())('room');
    const first = await send(g, star, 'failed');
    expect(g.get().warning).toBeNull();
    expect(localStorage.getItem('bwm:unconfirmed-gifts')).toBeNull();
    expect(await send(g, star, 'sent')).not.toBe(first);
  });
  it('every unconfirmed gift keeps its own id through a reload, whatever else was sent', async () => {
    let g = (await reload())('room');
    const s1 = await send(g, star, 'unknown'), r1 = await send(g, rose, 'unknown');
    await send(g, { ...rose, quantity: 10, total: 100 }, 'sent');
    g = (await reload())('room');
    expect(g.get().warning).toEqual(rose);
    expect(await send(g, star, 'sent')).toBe(s1);
    expect(await send(g, rose, 'sent')).toBe(r1);
    expect(localStorage.getItem('bwm:unconfirmed-gifts')).toBeNull();
  });
  it('a reload in the middle of a send warns and reuses the id', async () => {
    let g = (await reload())('creator'), id = '';
    g.run(star, (a) => { id = a.attemptId; return new Promise(() => {}); });
    g = (await reload())('creator');
    expect(g.get()).toMatchObject({ warning: star, locked: false });
    g.dismiss();
    g = (await reload())('creator');
    expect(g.get().warning).toBeNull();
    expect(await send(g, star, 'sent')).toBe(id);
  });
  it('two tabs open on the same room: a send still running in one is not the send of the other', async () => {
    const one = (await reload())('room'), two = (await reload())('room');
    let first = '';
    one.run(star, (a) => { first = a.attemptId; return new Promise((ok) => setTimeout(() => ok('unknown'), 100)); });
    const other = await send(two, star, 'sent');
    expect(other).not.toBe(first);
    expect(await send(two, star, 'sent')).toBe(first); // by now the first tab could not confirm it
  });
  it('is kept apart per person and recipient, and for a day', async () => {
    const guard = await reload();
    await send(guard('room'), star, 'unknown');
    expect(guard('other').get().warning).toBeNull();
    signIn('fan-2');
    expect(guard('room').get().warning).toBeNull();
    signIn('fan-1');
    expect(guard('room').get().warning).toEqual(star);
    localStorage.setItem('token', 'broken');
    expect(guard('room').get().warning).toEqual(star);
    vi.setSystemTime(Date.now() + 25 * 3600e3);
    expect((await reload())('room').get().warning).toBeNull();
  });
});

describe('physics', () => {
  const sim = (hz: number) => { let v = 1.2, a = 0; while (v) { const r = decay(v, 1000 / hz); v = r.v; a += r.moved; } return a; };
  it('rests in the same place at 60 and 120 Hz', () => {
    expect(Math.abs(sim(60) - sim(120))).toBeLessThan(1);
    const sp = (hz: number) => { let s = { x: 0, v: 0 }; for (let i = 0; i < hz; i++) s = stepSpring(s, 200, 1000 / hz); return s.x; };
    expect(Math.abs(sp(60) - sp(120))).toBeLessThan(1);
    expect(sp(60)).toBeCloseTo(200, 0);
  });
  it('caps a stalled frame, resists past limits', () => {
    expect(clampDt(5000)).toBe(32);
    expect(rubber(120, 0, 100)).toBeCloseTo(107);
  });
  it('only picks an allowed corner', () => {
    const at = { tl: { x: 0, y: 0 }, tr: { x: 100, y: 0 } };
    expect(pickCorner({ x: 90, y: 400 }, { vx: 0, vy: 3 }, at)).toBe('tr');
    expect(pickCorner({ x: 90, y: 0 }, { vx: -1, vy: 0 }, at)).toBe('tl');
  });
  it('circles stay in bounds, settle, and rest low', () => {
    const b: Ball[] = Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, x: 30 + i * 40, y: 40, vx: i % 2 ? 3 : -3, vy: -3, r: 20, rot: 0 }));
    let moving = true, n = 0;
    while (moving && n++ < 1200) {
      moving = stepBalls(b, 390, 400, 16.7);
      for (const c of b) { expect(c.x).toBeGreaterThanOrEqual(19.99); expect(c.x).toBeLessThanOrEqual(370.01); expect(c.y).toBeLessThanOrEqual(380.01); expect(c.y).toBeGreaterThanOrEqual(19.99); }
    }
    expect(moving).toBe(false);
    for (const c of b) expect(c.y).toBeGreaterThan(300);
  });
  it.each([[320, 20], [320, 24], [288, 24], [200, 24]])('8 gifts on a %i px picture always come to rest', (w, r) => {
    const b: Ball[] = Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, x: 30 + ((i * 53) % (w - 60)), y: 300, vx: 0, vy: 0, r, rot: 0 }));
    let n = 0;
    while (stepBalls(b, w, 396, 16.7) && n < 1000) n++;
    expect(n * 16.7).toBeLessThan(3100);
    expect(b.every((c) => c.vx === 0 && c.vy === 0)).toBe(true);
    b[0].held = true; expect(stepBalls(b, w, 396, 16.7)).toBe(true);
    b[0].held = false; rouse(b); expect(stepBalls(b, w, 396, 16.7)).toBe(true);
  });
  it('speed is 0 after a 50 ms pause', () => {
    const v = new VelocityTracker(); v.add(0, 0, 0); v.add(50, 0, 50);
    expect(v.get(55).vx).toBeCloseTo(1); expect(v.get(101).vx).toBe(0);
  });
  it('one gesture at a time', () => {
    const a = {}, b = {};
    expect(acquire(a)).toBe(true); expect(acquire(b)).toBe(false); release(a); expect(acquire(b)).toBe(true); release(b);
  });
});
