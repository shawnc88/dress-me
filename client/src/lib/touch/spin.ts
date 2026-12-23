import { TURN_GAIN } from './constants';
import { clampDt } from './physics';

/**
 * How a gift turns. Pure, no three.js.
 *
 * The orientation is a quaternion and the speed is in degrees per ms around the SCREEN's own axes, so a finger
 * going up always rolls the gift up, even when it is upside down. Left alone it sways; a finger takes over in any
 * direction; let go it coasts and then eases, the short way, back into the sway.
 */
export type Quat = [number, number, number, number];
export interface Spin {
  q: Quat;
  /** deg/ms around the screen's x (up and down) and y (side to side). */
  wx: number; wy: number;
  mode: 'sway' | 'held' | 'coast' | 'home' | 'still';
  /** ms of swaying, so it starts from the picture's own angle. */
  t: number;
  /** 0 to 1, how much of the sway shows. */
  fade: number;
  /** Way home, 0 to 1. */
  k: number;
  /** Speed when the finger came down, and where it has been. */
  ox: number; oy: number; px: number; py: number; moved: boolean;
}

export const SWAY = { yaw: 32, yawMs: 4800, pitch: 5, pitchMs: 6700, fadeMs: 600 };
const HOLD_TAU = 140, COAST_TAU = 900, HOME_MS = 700, SLOW = 0.05, MAX = 2.4, GAIN = 1.35, KICK = 0.5;
const RAD = Math.PI / 180;

export const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const unit = (q: Quat): Quat => { const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]; };
/** Turn by `rx` degrees around the screen's x and `ry` around its y. */
export function turnBy(q: Quat, rx: number, ry: number): Quat {
  const a = Math.hypot(rx, ry);
  if (a < 1e-6) return q;
  const s = Math.sin((a * RAD) / 2) / a;
  return unit(mul([rx * s, ry * s, 0, Math.cos((a * RAD) / 2)], q));
}
export function slerp(a: Quat, b: Quat, k: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = d < 0 ? -1 : 1; // the short way
  d = Math.min(1, d * s);
  if (d > 0.9995) return unit([0, 1, 2, 3].map((i) => a[i] + (b[i] * s - a[i]) * k) as Quat);
  const o = Math.acos(d), n = Math.sin(o), x = Math.sin((1 - k) * o) / n, y = (Math.sin(k * o) / n) * s;
  return [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y, a[3] * x + b[3] * y];
}
/** Degrees between two orientations. */
export const apart = (a: Quat, b: Quat) => (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])))) / RAD;
/** Where the front of the gift points: x right, y up, z at you. */
export const facing = ([x, y, z, w]: Quat) => ({ x: 2 * (x * z + w * y), y: 2 * (y * z - w * x), z: 1 - 2 * (x * x + y * y) });

export const still = (): Spin => ({ q: [0, 0, 0, 1], wx: 0, wy: 0, mode: 'still', t: 0, fade: 0, k: 0, ox: 0, oy: 0, px: 0, py: 0, moved: false });

const swayAt = (s: Spin, on: boolean): Quat => (on
  ? turnBy([0, 0, 0, 1], SWAY.pitch * Math.sin((2 * Math.PI * s.t) / SWAY.pitchMs) * s.fade, SWAY.yaw * Math.sin((2 * Math.PI * s.t) / SWAY.yawMs) * s.fade)
  : [0, 0, 0, 1]);

export function grab(s: Spin) {
  s.mode = 'held'; s.ox = s.wx; s.oy = s.wy; s.px = s.py = 0; s.moved = false;
}
/** Total finger movement since it came down, px. */
export function drag(s: Spin, dx: number, dy: number, gain = TURN_GAIN) {
  s.moved = true; s.wx = s.wy = 0;
  s.q = turnBy(s.q, (dy - s.py) * gain, (dx - s.px) * gain);
  s.px = dx; s.py = dy;
}
/** Finger speed in px/ms. */
export function letGo(s: Spin, vx: number, vy: number, coast = true) {
  if (!coast) { s.wx = s.wy = 0; s.mode = 'still'; return; }
  if (s.moved) {
    const add = (v: number, old: number) => v + (v * old > 0 ? old * 0.5 : 0);
    s.wx = add(vy * TURN_GAIN * GAIN, s.ox); s.wy = add(vx * TURN_GAIN * GAIN, s.oy);
    const n = Math.hypot(s.wx, s.wy);
    if (n > MAX) { s.wx *= MAX / n; s.wy *= MAX / n; }
  }
  s.mode = 'coast';
}
/** A tap: a small push sideways, the way it is already going. */
export function kick(s: Spin, v = KICK) { s.wy += s.wy < 0 ? -v : v; s.mode = 'coast'; }
export function goHome(s: Spin) { s.mode = 'home'; s.k = 0; }

/** One frame. Returns false when nothing will move until something happens. */
export function step(s: Spin, dtRaw: number, sway: boolean): boolean {
  const dt = clampDt(dtRaw);
  if (sway) { s.t += dt; s.fade = Math.min(1, s.fade + dt / SWAY.fadeMs); }
  const roll = (tau: number) => {
    const e = Math.exp(-dt / tau), m = tau * (1 - e);
    s.q = turnBy(s.q, s.wx * m, s.wy * m);
    s.wx *= e; s.wy *= e;
  };
  switch (s.mode) {
    case 'held':
      if (!s.moved) roll(HOLD_TAU);
      return s.moved ? sway : Math.hypot(s.wx, s.wy) > 0.003 || sway;
    case 'coast':
      roll(COAST_TAU);
      if (Math.hypot(s.wx, s.wy) < SLOW) goHome(s);
      return true;
    case 'home': {
      roll(COAST_TAU / 3); // what is left of the speed goes on under the way home, so there is no hitch
      const was = s.k;
      s.k = Math.min(1, s.k + dt / HOME_MS);
      const e = (k: number) => k * k * (3 - 2 * k);
      s.q = slerp(s.q, swayAt(s, sway), s.k >= 1 ? 1 : (e(s.k) - e(was)) / (1 - e(was)));
      if (s.k < 1) return true;
      s.wx = s.wy = 0;
      s.mode = sway ? 'sway' : 'still';
      return sway;
    }
    case 'still':
      if (!sway) return false;
      s.mode = 'home'; s.k = 0;
      return true;
    default:
      if (!sway) { goHome(s); return true; }
      s.q = swayAt(s, true);
      return true;
  }
}
