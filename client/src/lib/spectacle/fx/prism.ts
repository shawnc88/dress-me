import { BANDS } from '../looks';
import { ease, mix, span } from '../path';
import { comet, light, put, rnd, soft, spark, type Draw } from './sprites';

const C = BANDS.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))), HALF = 0.36, HIT = 700;
/** White light split seven ways, fine lines inside each colour. */
const fan = () => light('fan', 380, 300, (u, v) => {
  const x = u * 380, y = (v - 0.5) * 300, a = Math.atan2(y, Math.max(1, x)) / HALF;
  if (Math.abs(a) >= 1) return [0, 0, 0, 0];
  const p = Math.max(0, Math.min(5.999, ((a + 1) / 2) * 7 - 0.5)), i = Math.floor(p), k = ease((p - i - 0.3) / 0.4), A = C[i], B = C[i + 1];
  const pale = Math.max(0, 1 - u * 4), edge = Math.min(1, (1 - Math.abs(a)) * 7), fine = 0.8 + 0.2 * Math.cos(a * 70);
  return [0, 1, 2].map((n) => mix(mix(A[n], B[n], k), 255, pale)).concat(edge * (1 - u) ** 0.8 * fine) as [number, number, number, number];
});
/** Diamond: one white ray finds it and splits. The colours follow the stone, so turning it sweeps them. */
export const prism: Draw = (c, f) => {
  const { box: b, hero, t } = f, open = ease(span(t, HIT, HIT + 420)) * (1 - ease(span(t, Math.max(3400, f.leave - 300), Math.max(3400, f.leave - 300) + 700)));
  c.globalCompositeOperation = 'lighter';
  if (!f.wave) {
    // The ray: along the top, down the left, along the bottom, into the stone.
    const P: [number, number][] = [[b.W * 0.7, 5], [5, 5], [5, b.E - 30], [34, b.E - 6], [hero.x - hero.size * 0.2, b.E - 6], [hero.x, hero.y]];
    const L = P.slice(1).map((p, i) => Math.hypot(p[0] - P[i][0], p[1] - P[i][1])), all = L.reduce((x, y) => x + y, 0);
    const head = f.still ? all : all * ease(span(t, 40, HIT)), stay = f.still ? 0.5 : 1 - ease(span(t, 1300, 2300));
    if (stay > 0) {
      const draw = (from: number, to: number) => { let d = 0; c.beginPath(); L.forEach((l, i) => { const a = Math.max(from, d), z = Math.min(to, d + l); if (z > a) { const at = (q: number) => [mix(P[i][0], P[i + 1][0], (q - d) / l), mix(P[i][1], P[i + 1][1], (q - d) / l)] as const; const [x, y] = at(a), [X, Y] = at(z); c.moveTo(x, y); c.lineTo(X, Y); } d += l; }); c.stroke(); };
      c.lineCap = 'round'; c.strokeStyle = '#7FEFFF'; c.lineWidth = 12; c.globalAlpha = 0.22 * stay * f.a; draw(0, head);
      c.strokeStyle = '#FFFFFF'; c.lineWidth = 2.4; c.globalAlpha = 0.95 * stay * f.a; draw(0, head);
    }
    const flash = f.still ? 0 : Math.max(0, 1 - Math.abs(t - HIT - 60) / 240);
    if (flash > 0) { c.globalAlpha = flash * f.a; put(c, spark('#9FFFF6'), hero.x, hero.y, hero.size * 2.6); }
  }
  if (open > 0 && !f.wave) {
    const turn = hero.face * 0.62, len = b.H * 1.02 + 40, w = len * (300 / 380);
    for (const [an, s, d] of [[-Math.PI / 2 - 0.1, 1, 1], [Math.PI + 0.1, 0.86, -1]] as const) {
      c.save(); c.translate(hero.x, hero.y); c.rotate(an + turn * d); c.scale(1, open * d);
      c.globalCompositeOperation = 'source-over'; c.globalAlpha = 0.5 * open * f.a; c.drawImage(fan(), 0, -w / 2, len * s, w);
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.4 * open * f.a; c.drawImage(fan(), 0, -w / 2, len * s, w); c.restore();
    }
    c.globalAlpha = 0.5 * open * f.a; put(c, soft('#BFFFF8'), hero.x, hero.y, hero.size * 1.7);
  }
  for (let i = 0; i < f.n; i++) {
    const r = (k: number) => rnd(f.seed, i, k), u = (t - HIT - r(1) * (f.wave ? 200 : 1500)) / 1000, life = 2.6 + r(2);
    if (u <= 0 || u > life) continue;
    const an = i % 2 ? -Math.PI / 2 + (r(3) - 0.45) * 0.9 : Math.PI + r(3) * 0.35, v = 170 + r(4) * 330, d = (1 - Math.exp(-1.2 * u)) / 1.2;
    const x = f.at.x + Math.cos(an) * v * d, y = Math.min(b.E - 8, f.at.y + Math.sin(an) * v * d + 16 * u * u), S = 9 + r(5) * 15;
    const spin = Math.cos(u * (3 + r(6) * 4) + r(7) * 6), white = Math.max(0, Math.abs(spin) - 0.9) * 10;
    c.save(); c.translate(x, y); c.rotate(r(8) * 6.3 + u * (r(9) - 0.5) * 3); c.scale(Math.max(0.12, Math.abs(spin)), 1);
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = f.a * Math.min(1, u * 6) * (1 - ease((u - life + 0.8) / 0.8));
    c.beginPath(); c.moveTo(0, -S); c.lineTo(S * 0.72, S * 0.55); c.lineTo(-S * 0.5, S * 0.8); c.closePath();
    c.fillStyle = white > 0.2 ? '#FFFFFF' : 'rgba(205,255,250,.3)'; c.fill();
    c.beginPath(); c.moveTo(0, -S); c.lineTo(S * 0.1, S * 0.2); c.lineTo(-S * 0.5, S * 0.8); c.closePath(); c.fillStyle = 'rgba(255,255,255,.5)'; c.fill();
    c.lineWidth = 2; c.strokeStyle = BANDS[i % 7]; c.beginPath(); c.moveTo(0, -S); c.lineTo(S * 0.72, S * 0.55); c.stroke(); c.restore();
    if (white > 0.4) { c.globalCompositeOperation = 'lighter'; put(c, spark('#FFFFFF'), x, y, S * 2.4); }
  }
  c.globalCompositeOperation = 'source-over'; void comet;
};
