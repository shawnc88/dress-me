import { ease, mix, span } from '../path';
import { light, put, rnd, soft, spark, type Draw } from './sprites';

const HALF = 0.24; // rad, half of the cone
const cone = () => light('cone', 420, 260, (u, v) => {
  const x = u * 420, y = (v - 0.5) * 260, r = x / 420, an = Math.abs(Math.atan2(y, Math.max(1, x))) / HALF;
  if (an >= 1) return [0, 0, 0, 0];
  const edge = 1 - an ** 3.2, core = Math.max(0, 1 - an * 1.5), reach = (1 - r) ** 0.55 * (0.86 + 0.14 * Math.min(1, r * 9));
  return [255, mix(196, 246, core), mix(110, 220, core), Math.min(1, edge * reach * (0.6 + 0.4 * core))];
});
/** Where the lamp points at time t: the bottom left, over the top to the right corner, then down onto the name. */
export function aim(t: number, x: number, y: number, b: { W: number; E: number; T: number }) {
  const low = Math.atan2(b.E - 14 - y, 0.06 * b.W - x), high = Math.atan2(b.T - y, b.W - 14 - x) + 2 * Math.PI, name = Math.atan2(b.E + 34 - y, 0.2 * b.W - x);
  if (t < 2150) return mix(low, high, ease(span(t, 850, 2100)));
  return mix(high, name, ease(span(t, 2200, 2950)));
}
/** Spotlight: the room goes dark, the lamp comes on, and one real beam sweeps round to the giver's name. */
export const beam: Draw = (c, f) => {
  const { box: b, hero } = f, x = hero.x - hero.size * 0.2, y = hero.y - hero.size * 0.06;
  const on = f.still ? 1 : f.t < 620 ? 0 : f.t < 660 ? 1 : f.t < 710 ? 0.15 : f.t < 750 ? 0.9 : f.t < 800 ? 0.3 : 1;
  const a = f.a * on * (1 - ease(span(f.t, f.leave, f.leave + 700)));
  if (a <= 0) return;
  const an = f.still ? aim(4000, x, y, b) : aim(f.t, x, y, b), len = Math.hypot(b.W, b.E) * 1.02, w = len * (260 / 420);
  c.save(); c.translate(x, y); c.rotate(an);
  c.globalAlpha = 0.62 * a; c.drawImage(cone(), 0, -w / 2, len, w);
  c.globalCompositeOperation = 'lighter';
  c.globalAlpha = 0.5 * a; c.drawImage(cone(), 0, -w * 0.21, len * 0.8, w * 0.42);
  c.restore();
  c.globalCompositeOperation = 'lighter';
  const down = Math.sin(an) > 0 ? (b.E - y) / Math.sin(an) : 0, px = x + Math.cos(an) * down;
  if (down > 0 && px > -60 && px < b.W) { c.globalAlpha = 0.75 * a; put(c, soft('#FFD79A'), px, b.E - 2, 220, 46); }
  for (let i = 0; i < f.n; i++) {
    const r = (k: number) => rnd(f.seed, i, k), t = f.t / 1000;
    const mx = r(1) * b.W + 10 * Math.sin(t * 0.7 + r(3) * 6), my = b.T + r(2) * b.H - t * (5 + r(4) * 9);
    let d = Math.abs(Math.atan2(my - y, mx - x) - an) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d;
    const lit = Math.max(0, 1 - d / HALF);
    if (lit <= 0) continue;
    c.globalAlpha = a * Math.min(1, lit * 1.6) * (0.45 + 0.55 * r(5));
    put(c, spark('#FFE0A8'), mx, my, 6 + r(6) * 9);
  }
  c.globalAlpha = a; // the lens
  put(c, spark('#FFD79A'), x, y, hero.size * (0.95 + 0.05 * Math.sin(f.t / 60)));
  c.globalCompositeOperation = 'source-over';
};
