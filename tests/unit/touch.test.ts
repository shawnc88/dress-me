import { describe, expect, it, vi } from 'vitest';
import { VelocityTracker } from '../../client/src/lib/touch/velocity';
import { decay, pickCorner, rubber, stepBalls, stepSpring, clampDt, type Ball } from '../../client/src/lib/touch/physics';
import { RESTING, reduce, throwAllowed, type ThrowEvent, type ThrowState } from '../../client/src/lib/touch/sendMachine';
import { SendGuard } from '../../client/src/lib/touch/useSendGuard';
import { acquire, release } from '../../client/src/lib/touch/gestureLock';

const quote = { giftId: 'crown', label: 'Crown', quantity: 1, total: 500 };
const LINE = 300;
const play = (events: ThrowEvent[], from: ThrowState = RESTING) => {
  let s = from, sends = 0;
  for (const e of events) { const r = reduce(s, e); s = r.state; if (r.send) sends++; }
  return { s, sends };
};
const lift: ThrowEvent = { type: 'lift', quote };
const move = (y: number, t: number): ThrowEvent => ({ type: 'move', y, lineY: LINE, t });
const up = (y: number, t: number, vy = 0): ThrowEvent => ({ type: 'release', y, lineY: LINE, t, vy });
const armed = [lift, move(270, 0), move(270, 130)];

describe('throw to send', () => {
  it('sends once when armed, and never twice', () => {
    expect(play([...armed, up(270, 140)]).sends).toBe(1);
    expect(play([...armed, up(270, 140), up(270, 141), lift, ...armed, up(270, 400)]).sends).toBe(1);
  });
  it('a flick below the line, or a fast one through it, sends nothing', () => {
    expect(play([lift, move(400, 0), up(400, 20, -3)]).sends).toBe(0);
    expect(play([lift, move(100, 0), up(50, 60, -3)]).sends).toBe(0);
    expect(play([lift, move(100, 0), up(50, 500, -3)]).sends).toBe(0);
  });
  it('less than 24 px above the line never arms', () => {
    expect(play([lift, move(277, 0), move(277, 900)]).s.phase).toBe('lifted');
  });
  it('dragging back, falling fast, cancelling or a price change sends nothing', () => {
    expect(play([...armed, move(301, 150), up(301, 160)]).sends).toBe(0);
    expect(play([...armed, up(270, 140, 0.4)]).sends).toBe(0);
    expect(play([...armed, { type: 'cancel' }, up(200, 150)]).sends).toBe(0);
    expect(play([...armed, { type: 'quote', quote: { ...quote, total: 600 } }, up(200, 150)]).sends).toBe(0);
    expect(play([...armed, { type: 'quote', quote: null }, up(200, 150)]).sends).toBe(0);
  });
  it('unknown never sends again by itself', () => {
    const r = play([...armed, up(270, 140), { type: 'settle', result: 'unknown' }, up(270, 150), { type: 'rest' }]);
    expect(r.sends).toBe(1);
    expect(r.s.phase).toBe('resting');
  });
  it('limits', () => {
    expect(throwAllowed(quote, 500)).toBe(true);
    expect(throwAllowed(quote, 499)).toBe(false);
    expect(throwAllowed({ ...quote, total: 1001 }, 9999)).toBe(false);
    expect(throwAllowed({ ...quote, total: 11, quantity: 11 }, 9999)).toBe(false);
  });
});

describe('send guard', () => {
  it('button and throw together call onSend once; unlocks after it settles', async () => {
    const g = new SendGuard(); const onSend = vi.fn(async () => 'sent' as const); const res = vi.fn();
    expect(g.run(quote, onSend, res)).toBe(true);
    expect(g.run(quote, onSend, res)).toBe(false);
    await vi.waitFor(() => expect(res).toHaveBeenCalledWith('sent'));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(g.locked).toBe(false);
  });
  it('a throw or rejection is unknown, not failed', async () => {
    const res = vi.fn();
    new SendGuard().run(quote, async () => { throw new Error('net'); }, res);
    await vi.waitFor(() => expect(res).toHaveBeenCalledWith('unknown'));
  });
  it('a timeout reports unknown and stays locked until the call settles', async () => {
    vi.useFakeTimers();
    const g = new SendGuard(undefined, 100); const res = vi.fn(); let done!: (r: 'sent') => void;
    const onSend = vi.fn(() => new Promise<'sent'>((r) => { done = r; }));
    g.run(quote, onSend, res);
    vi.advanceTimersByTime(101);
    expect(res).toHaveBeenLastCalledWith('unknown');
    expect(g.run(quote, onSend, res)).toBe(false);
    done('sent'); await vi.runAllTimersAsync();
    expect(res).toHaveBeenLastCalledWith('sent');
    expect(g.locked).toBe(false); expect(onSend).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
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
  it('speed is 0 after a 50 ms pause', () => {
    const v = new VelocityTracker(); v.add(0, 0, 0); v.add(50, 0, 50);
    expect(v.get(55).vx).toBeCloseTo(1); expect(v.get(101).vx).toBe(0);
  });
  it('one gesture at a time', () => {
    const a = {}, b = {};
    expect(acquire(a)).toBe(true); expect(acquire(b)).toBe(false); release(a); expect(acquire(b)).toBe(true); release(b);
  });
});
