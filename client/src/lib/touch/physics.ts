import { DOCK_PROJECT, DT_MAX, FLOOR_TAU, GRAVITY, RESTITUTION, RUBBER, SETTLE_MAX, SLEEP_MS, SLEEP_PX, SNAP_SPRING, TURN_STOP, TURN_TAU } from './constants';

export const clampDt = (dt: number) => Math.max(0, Math.min(DT_MAX, dt));
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Exact decay, so 60 Hz and 120 Hz stop at the same angle. */
export function decay(v: number, dt: number, tau = TURN_TAU, stop = TURN_STOP) {
  const k = Math.exp(-dt / tau);
  const next = v * k;
  return { v: Math.abs(next) < stop ? 0 : next, moved: v * tau * (1 - k) };
}

export interface Spring { x: number; v: number } // v in px/ms

/** 4 ms sub-steps keep the path independent of the display's refresh rate. */
export function stepSpring(s: Spring, target: number, dtRaw: number, cfg = SNAP_SPRING): Spring {
  let { x, v } = s;
  let left = clampDt(dtRaw);
  while (left > 0) {
    const h = Math.min(4, left) / 1000;
    const a = (-cfg.stiffness * (x - target) - cfg.damping * v * 1000) / cfg.mass; // px/s^2
    v += (a * h) / 1000;
    x += v * 1000 * h;
    left -= 4;
  }
  return { x, v };
}
export const springDone = (s: Spring, target: number) => Math.abs(s.x - target) < 0.3 && Math.abs(s.v) < 0.01;

/** Resist movement past a limit instead of stopping dead. */
export function rubber(v: number, min: number, max: number) {
  if (v < min) return min + (v - min) * RUBBER;
  if (v > max) return max + (v - max) * RUBBER;
  return v;
}

export type Corner = 'tl' | 'tr' | 'bl' | 'br';
export type CornerMap = Partial<Record<Corner, { x: number; y: number }>>;
export function pickCorner(p: { x: number; y: number }, v: { vx: number; vy: number }, at: CornerMap): Corner {
  const x = p.x + v.vx * DOCK_PROJECT, y = p.y + v.vy * DOCK_PROJECT;
  let best: Corner | null = null, d = Infinity;
  for (const k of Object.keys(at) as Corner[]) {
    const c = at[k]!;
    const n = Math.hypot(c.x - x, c.y - y);
    if (n < d) { d = n; best = k; }
  }
  if (!best) throw new Error('pickCorner needs at least one corner');
  return best;
}

export interface Ball { id: string; x: number; y: number; vx: number; vy: number; r: number; rot: number; held?: boolean;
  /** Sleep bookkeeping, owned by stepBalls. */
  ax?: number; ay?: number; still?: number; age?: number }
/** Call when something disturbs the pile, or it may still count as settled. */
export const rouse = (balls: Ball[]) => balls.forEach((b) => { b.still = 0; b.age = 0; });

/** Circles in a box: 8 at most in the room, 16 on the studio table. x,y are centres. Returns true while anything moves. */
export function stepBalls(balls: Ball[], w: number, floor: number, dtRaw: number): boolean {
  const dt = clampDt(dtRaw);
  const steps = Math.max(1, Math.ceil(dt / 8));
  const h = dt / steps;
  for (let n = 0; n < steps; n++) {
    for (const b of balls) {
      if (b.held) continue;
      b.vy += GRAVITY * h;
      b.x += b.vx * h; b.y += b.vy * h;
      if (b.y + b.r >= floor - 0.5) {
        const k = decay(b.vx, h, FLOOR_TAU, 0.01);
        b.vx = k.v; b.rot += (k.moved / b.r) * 57.3;
      }
    }
    for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j];
      const dx = b.x - a.x || 0.01, dy = b.y - a.y;
      const d = Math.hypot(dx, dy), gap = a.r + b.r - d;
      if (gap <= 0) continue;
      const nx = dx / d, ny = dy / d;
      const wa = a.held ? 0 : b.held ? 1 : 0.5;
      a.x -= nx * gap * wa; a.y -= ny * gap * wa;
      b.x += nx * gap * (1 - wa); b.y += ny * gap * (1 - wa);
      const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rel < 0) {
        const imp = -(1 + RESTITUTION) * rel;
        a.vx -= imp * nx * wa; a.vy -= imp * ny * wa;
        b.vx += imp * nx * (1 - wa); b.vy += imp * ny * (1 - wa);
      }
    }
    for (const b of balls) {
      if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * RESTITUTION; }
      if (b.x > w - b.r) { b.x = w - b.r; b.vx = -Math.abs(b.vx) * RESTITUTION; }
      if (b.y < b.r) { b.y = b.r; b.vy = Math.max(0, b.vy); }
      if (b.y > floor - b.r) { b.y = floor - b.r; b.vy = Math.abs(b.vy) < 0.12 ? 0 : -Math.abs(b.vy) * RESTITUTION; }
    }
  }
  // Rest is judged by distance travelled, not by touching the floor: a gift lying on others is at rest too.
  let moving = false;
  for (const b of balls) {
    if (b.held) { b.still = 0; b.age = 0; moving = true; continue; }
    b.age = (b.age ?? 0) + dt;
    if (b.ax === undefined || Math.hypot(b.x - b.ax, b.y - b.ay!) > SLEEP_PX) { b.ax = b.x; b.ay = b.y; b.still = 0; } else b.still = (b.still ?? 0) + dt;
    if (b.still! < SLEEP_MS && b.age < SETTLE_MAX) moving = true;
  }
  if (!moving) for (const b of balls) b.vx = b.vy = 0;
  return moving;
}
