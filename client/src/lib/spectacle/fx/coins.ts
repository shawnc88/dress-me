import { ease, span } from '../path';
import { glint, put, rnd, sides, sprite, turned, type Draw } from './sprites';

const N = 12, S = 72;
/** Twelve steps of one coin turning over: rim, face, a small crown struck into it. */
const coin = (i: number) => sprite(`coin ${i}`, S, S, (c) => {
  const th = (i / N) * Math.PI, w = Math.max(0.09, Math.abs(Math.cos(th))), thick = 6 * Math.sin(th), R = 31, lit = 0.5 + 0.5 * Math.cos(th * 2 + 0.7);
  c.translate(S / 2, S / 2);
  const side = c.createLinearGradient(0, -R, 0, R); side.addColorStop(0, '#FFE08A'); side.addColorStop(0.5, '#B9771A'); side.addColorStop(1, '#5F3606');
  c.fillStyle = side;
  c.beginPath(); c.ellipse(thick / 2, 0, R * w, R, 0, 0, 7); c.ellipse(-thick / 2, 0, R * w, R, 0, 0, 7); c.fill(); c.fillRect(-thick / 2, -R, thick, 2 * R);
  c.translate(-thick / 2, 0); c.scale(w, 1);
  const g = c.createLinearGradient(-R, -R, R, R); g.addColorStop(0, lit > 0.5 ? '#FFF7D4' : '#FFE08A'); g.addColorStop(0.42, '#F7C544'); g.addColorStop(1, '#B06F13');
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, R, 0, 7); c.fill();
  c.strokeStyle = 'rgba(110,62,6,.65)'; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, R - 6, 0, 7); c.stroke();
  c.strokeStyle = 'rgba(255,250,220,.9)'; c.lineWidth = 1.6; c.beginPath(); c.arc(0, 0, R - 1.6, 2.6, 5.2); c.stroke();
  c.beginPath(); [[-14, 9], [-15, -7], [-7, 1], [0, -12], [7, 1], [15, -7], [14, 9]].forEach(([x, y]) => c.lineTo(x, y)); c.closePath();
  c.fillStyle = 'rgba(122,70,8,.55)'; c.fill(); c.translate(-1, -1.4); c.fillStyle = '#FFE59A'; c.fill();
});
const G = 1500;
/** Crown: coins pour down both sides, bounce, ring on their rims and slide away. */
export const coins: Draw = (c, f) => {
  const { box: b, at, hero } = f, t = f.t / 1000, strip = b.solo ? b.W * 0.3 : 62 * b.s;
  if (!f.wave) {
    const a = f.a * ease(span(f.t, 150, 700)) * (1 - ease(span(f.t, 4000, 5200)));
    c.globalCompositeOperation = 'lighter';
    sides(c, b, '#D98A1E', b.W * 0.34, 0.5 * a);
    c.globalCompositeOperation = 'source-over';
  }
  for (let i = 0; i < f.n; i++) {
    const r = (k: number) => rnd(f.seed, i, k), left = i % 2 === 0, big = (15 + r(1) * 14) * b.s, R = big / 2;
    let u = t - (f.wave ? 0 : 0.25) - r(2) * (f.wave ? 0.7 : 2.1);
    if (u <= 0) continue;
    const y0 = b.T - 26 - r(3) * 30, floor = b.E - R * 0.8 - r(4) * 9, h = floor - y0, t1 = Math.sqrt((2 * h) / G), v = G * t1;
    let y = floor, spin = 5 + r(5) * 9, flat = 1, gone = 0;
    const total = u;
    if (u < t1) y = y0 + 0.5 * G * u * u;
    else {
      u -= t1; const v1 = v * (0.3 + r(6) * 0.16), d1 = (2 * v1) / G;
      if (u < d1) y = floor - v1 * u + 0.5 * G * u * u;
      else { u -= d1; const v2 = v1 * 0.45, d2 = (2 * v2) / G; if (u < d2) y = floor - v2 * u + 0.5 * G * u * u; else { u -= d2; flat = Math.max(0.3, 1 - u * 1.6); spin *= 2.4; y = floor + R * (1 - flat) * 0.7; gone = span(u, 0.5, 0.95); } }
    }
    const on = Math.max(0, total - t1), x0 = 8 + r(7) * strip, drift = (r(8) - 0.42) * 46 * Math.min(on, 1.1) - 70 * Math.max(0, on - 1.1);
    const x = left ? x0 + drift : b.W - x0 - drift;
    c.globalAlpha = f.a * Math.min(1, total * 9) * (1 - gone);
    if (c.globalAlpha <= 0.01) continue;
    const face = (total * spin + r(9) * 6) % Math.PI;
    turned(c, coin(Math.floor((face / Math.PI) * N) % N), x, y, big, big, (r(10) - 0.5) * 0.9 + on * 0.6 * (left ? -1 : 1), 1, flat);
    if (i % 3 === 0 && Math.abs(Math.cos(face)) > 0.97) { c.globalCompositeOperation = 'lighter'; put(c, glint(), x - R * 0.35, y - R * 0.35, big * 1.3); c.globalCompositeOperation = 'source-over'; }
  }
  void at; void hero;
};
