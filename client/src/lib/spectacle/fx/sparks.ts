import { ease, span } from '../path';
import { comet, glint, put, rnd, soft, spark, turned, type Draw } from './sprites';

const HIT = 520;
/** Star: it strikes the edge like flint, then shooting stars cross the corners. */
export const sparks: Draw = (c, f) => {
  const { box: b, at } = f, t = (f.t - HIT) / 1000, x0 = at.x, y0 = b.solo ? at.y + at.size * 0.5 : b.E - 3;
  c.globalCompositeOperation = 'lighter';
  c.lineCap = 'round';
  if (t > 0 && !f.wave) {
    const go = 1 - Math.exp(-t * 5), dim = Math.exp(-t * 2.6);
    c.globalAlpha = f.a * dim; // a line of light runs out along the edge
    c.save(); c.translate(x0, y0); c.scale(-1, 1); c.drawImage(comet('#FFD84D'), 0, 0, 200, 16, 0, -5, x0 * go + 30, 10); c.restore();
    c.drawImage(comet('#FFD84D'), x0 - 40, y0 - 4, (b.W - x0 + 60) * go, 8);
    c.globalAlpha = f.a * Math.exp(-t * 7);
    put(c, spark('#FFE27A'), x0, y0, 340);
    c.globalAlpha = f.a * 0.7 * Math.exp(-t * 1.8);
    put(c, soft('#2F6BFF'), x0, y0, 420, 200);
  }
  const lines = f.n, shots = f.wave ? 0 : 11, bits: [number, number, number, number, number, number][] = [];
  for (let i = 0; i < lines && t > 0; i++) {
    const r = (k: number) => rnd(f.seed, i, k), life = 0.7 + r(1) * 1.1;
    if (t > life) continue;
    const dir = r(2) < 0.72 ? -1 : 1, v = 160 + r(3) ** 1.4 * 760, vy = 90 + r(4) * 520;
    const p = (u: number) => { const d = (1 - Math.exp(-1.9 * u)) / 1.9; let h = vy * u - 470 * u * u; if (h < 0) h = Math.abs(Math.sin(u * 9 + i)) * 26 * Math.exp(-u * 3); return [x0 + dir * v * d, y0 - h] as const; };
    const [x, y] = p(t), [px, py] = p(Math.max(0, t - 0.06));
    bits.push([px, py, x, y, 1 - t / life, i]);
  }
  // On a bright picture light alone cannot be seen, so each spark first burns a dark amber line under itself.
  c.globalCompositeOperation = 'source-over'; c.strokeStyle = '#A34A00';
  c.globalAlpha = 0.55 * f.a; c.lineWidth = 4.6; c.beginPath();
  for (const [px, py, x, y, k] of bits) if (k > 0.3) { c.moveTo(px, py); c.lineTo(x, y); }
  c.stroke();
  for (const [px, py, x, y, k, i] of bits) {
    c.globalAlpha = f.a * Math.min(1, k * 2.4);
    c.strokeStyle = i % 7 === 0 ? '#BFD8FF' : k > 0.55 ? '#FFF6D2' : k > 0.28 ? '#FFD84D' : '#FF9E1F';
    c.lineWidth = 1.4 + 2.2 * k;
    c.beginPath(); c.moveTo(px, py); c.lineTo(x, y); c.stroke();
  }
  c.globalCompositeOperation = 'lighter';
  for (const [, , x, y, k, i] of bits) if (i % 3 === 0) { c.globalAlpha = f.a * Math.min(1, k * 2); put(c, spark('#FFD84D'), x, y, 20 * k + 6); }
  for (let i = 0; i < shots; i++) {
    const k = (f.t - 760 - i * 175) / 520, right = i % 2 === 0;
    if (k <= 0 || k > 1.9) continue;
    const r = (j: number) => rnd(f.seed + 9, i, j), len = 190 + r(1) * 90, y1 = b.T + 10 + r(2) * b.H * 0.4, x1 = 44 + r(3) * 64;
    const go = Math.min(1, k), a = (Math.PI / 180) * 56, X = x1 - Math.cos(a) * len * (1 - go), Y = y1 + 70 - Math.sin(a) * len * (1 - go);
    const x = right ? b.W - X : X;
    c.globalAlpha = f.a * (k < 1 ? Math.min(1, k * 4) : Math.max(0, 1 - (k - 1) * 2.4));
    if (k < 1.4) { c.save(); c.translate(x, Y); c.rotate(right ? Math.PI - a : a); c.globalCompositeOperation = 'source-over'; const g = c.globalAlpha; c.globalAlpha = g * 0.6; c.drawImage(comet('#1B4FD0'), -158, -11, 164, 22); c.globalAlpha = g; c.drawImage(comet('#FFC22E'), -146, -6, 148, 12); c.restore(); c.globalCompositeOperation = 'lighter'; }
    const pop = ease(span(k, 0.85, 1.05)) * (1 - ease(span(k, 1.1, 1.8)));
    if (pop > 0) { c.globalAlpha = f.a * Math.min(1, pop * 1.3); put(c, soft('#7FB2FF'), x, Y, 120 * pop); turned(c, glint(), x, Y, 78 * pop, 78 * pop, k * 0.5); }
  }
  c.globalCompositeOperation = 'source-over';
};
