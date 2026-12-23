import { ease, mix, span } from '../path';
import { put, rnd, soft, spark, type Draw } from './sprites';

const MEET = 1100, LIFT = 3300;
/** Halo: two lights run round the picture and close it in gold; then the line lifts and becomes a halo. */
export const ring: Draw = (c, f) => {
  const { box: b, t } = f, wave = f.wave;
  if (wave) return;
  const k = f.still ? 0 : ease(span(t, LIFT, LIFT + 900)), i = 4, top = b.solo ? 4 : 4;
  // The picture's own edge, on its way to being a ring over the head.
  const cx = b.W / 2, hx = b.W * 0.2, hy = 15, ty = b.T + (b.solo ? 60 : 16);
  const L = mix(i, cx - hx, k), R = mix(b.W - i, cx + hx, k), Tp = mix(top, ty - hy, k), B = mix(b.E - i, ty + hy, k);
  const w = R - L, h = B - Tp, rx = mix(26, w / 2, k), ry = mix(26, h / 2, k);
  const go = f.still ? 1 : ease(span(t, 60, MEET)), up = span(t, LIFT + 1100, LIFT + 2100), out = 1 - ease(up);
  const flare = f.still ? 0 : Math.max(0, 1 - Math.abs(t - MEET - 80) / 260), breath = 0.88 + 0.12 * Math.sin((t - MEET) / 330);
  const a = f.a * out, len = w + h - (4 - Math.PI) * Math.min(rx, ry);
  if (a <= 0) return;
  c.save(); c.translate(0, -26 * ease(up)); c.lineCap = 'butt';
  const half = (dir: 1 | -1) => {
    const X = (v: number) => cx + dir * v, q = w / 2;
    c.beginPath(); c.moveTo(cx, B); c.lineTo(X(q - rx), B); c.ellipse(X(q - rx), B - ry, rx, ry, 0, Math.PI / 2, dir > 0 ? 0 : Math.PI, dir > 0);
    c.lineTo(X(q), Tp + ry); c.ellipse(X(q - rx), Tp + ry, rx, ry, 0, dir > 0 ? 0 : Math.PI, dir > 0 ? -Math.PI / 2 : Math.PI * 1.5, dir > 0); c.lineTo(cx, Tp);
  };
  c.globalCompositeOperation = 'lighter';
  // Closed, it is one line, so nothing doubles up where the halves met.
  const line = () => {
    if (go < 1) { for (const d of [1, -1] as const) { half(d); c.setLineDash([len * go, 9999]); c.stroke(); } return; }
    c.setLineDash([]); c.beginPath(); c.moveTo(cx, B); c.lineTo(R - rx, B); c.ellipse(R - rx, B - ry, rx, ry, 0, Math.PI / 2, 0, true); c.lineTo(R, Tp + ry); c.ellipse(R - rx, Tp + ry, rx, ry, 0, 0, -Math.PI / 2, true);
    c.lineTo(L + rx, Tp); c.ellipse(L + rx, Tp + ry, rx, ry, 0, -Math.PI / 2, -Math.PI, true); c.lineTo(L, B - ry); c.ellipse(L + rx, B - ry, rx, ry, 0, Math.PI, Math.PI / 2, true); c.closePath(); c.stroke();
  };
  const wide = mix(64, 34, k);
  for (let q = 0; q < 9; q++) { // many thin layers, so the glow falls away without steps
    const u = q / 8; c.lineWidth = 5 + (wide - 5) * (1 - u) ** 1.6 * (1 + flare * 0.5); c.strokeStyle = u < 0.45 ? '#D9912A' : u < 0.8 ? '#F5C044' : '#FFE3A0';
    c.globalAlpha = Math.min(1, a * (0.05 + 0.13 * u * u) * breath * (1 + flare)); line();
  }
  c.globalCompositeOperation = 'source-over';
  c.lineWidth = 3.4; c.strokeStyle = '#FFFBEF'; c.globalAlpha = a; line();
  c.setLineDash([]);
  c.globalCompositeOperation = 'lighter';
  if (go < 1) { // the two runners
    const d = len * go, q = w / 2;
    const p = d < q ? [d, B] : d < q + h ? [q, B - (d - q)] : [q - (d - q - h), Tp];
    c.globalAlpha = a;
    for (const s of [1, -1]) { put(c, soft('#FFE9B0'), cx + s * p[0], p[1], 150); put(c, spark('#FFE9B0'), cx + s * p[0], p[1], 46); }
  }
  if (flare > 0) { c.globalAlpha = a * flare; put(c, spark('#FFF0C2'), cx, Tp + 2, 300, 120); }
  if (k > 0) { c.globalAlpha = a * k * 0.6; put(c, soft('#FFE9B0'), cx, ty, b.W * 0.7, 90); }
  c.restore();
  for (let j = 0; j < f.n; j++) {
    const r = (m: number) => rnd(f.seed, j, m), u = (t - 900 - r(1) * 1500) / 3000;
    if (u <= 0 || u >= 1) continue;
    const x = r(2) * 42, y = mix(b.E - 6, b.T + 20 + r(3) * b.H * 0.4, u);
    c.globalAlpha = f.a * Math.sin(u * Math.PI) * (0.6 + 0.4 * Math.sin(t / 90 + j)); put(c, spark('#FFE3A0'), j % 2 ? x : b.W - x, y, 7 + r(4) * 9);
  }
  c.globalCompositeOperation = 'source-over';
};
