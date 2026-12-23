import { comet, put, rnd, soft, spark, type Draw } from './sprites';

const GOLD = '#FFD25A', PINK = '#FF3FD0', BLUE = '#3FD8FF', GREEN = '#7CFF8A', WHITE = '#FFF3D6';
type Shape = 'ball' | 'ring' | 'palm' | 'double';
const SHOW: [number, number, number, string, Shape][] = [ // at ms, x, y, colour, shape
  [0, 0.17, 0.14, GOLD, 'ball'], [420, 0.86, 0.1, PINK, 'ring'], [800, 0.1, 0.52, WHITE, 'palm'], [1250, 0.84, 0.36, BLUE, 'ball'], [1900, 0.2, 0.2, GREEN, 'double'],
];
const CLIMB = 380;
/** Fireworks: real shells. They climb, burst in the corners, fall and crackle. The gift itself is the last one. */
export const shells: Draw = (c, f) => {
  const { box: b } = f, per = Math.max(10, Math.floor(f.n / 5));
  const last: [number, number, number, string, Shape] = [f.gone - CLIMB - 60, (b.W - 60) / b.W, 0.12, GOLD, 'double'];
  c.globalCompositeOperation = 'lighter'; c.lineCap = 'round';
  (f.wave ? SHOW.slice(0, 2) : f.gone > 0 ? [...SHOW, last] : SHOW).forEach(([at, fx, fy, color, shape], s) => {
    const t = (f.t - at - CLIMB) / 1000, X = (f.wave ? 1 - fx : fx) * b.W, Y = b.T + fy * b.H, hero = s === 5;
    if (t < 0) {
      const k = 1 + (t * 1000) / CLIMB;
      if (k <= 0 || hero) return;
      const y = b.E + (Y - b.E) * (1 - (1 - k) ** 2), x = X + Math.sin(k * 14 + s) * 2.5;
      c.save(); c.translate(x, y); c.rotate(-Math.PI / 2); c.globalAlpha = f.a * 0.9; c.drawImage(comet(color), -90 * k, -3, 90 * k, 6); c.restore();
      return;
    }
    if (t > 1.75) return;
    if (!f.still) { c.globalAlpha = f.a * 0.85 * Math.exp(-t * 16); put(c, spark(color), X, Y, 170); }
    c.globalAlpha = f.a * 0.62 * Math.exp(-t * 2.6); put(c, soft(color), X, Y, 380);
    const n = shape === 'palm' ? 14 : per, back = shape === 'palm' ? 0.34 : 0.13 + 0.16 * Math.min(1, t * 1.6), spread = Math.min(1.1, b.H / 420) * (hero ? 1.1 : 1);
    const heads: number[] = [];
    // Three passes, dim tail to bright head, so each line tapers without a gradient of its own.
    for (let pass = 0; pass < 3; pass++) {
      c.beginPath();
      for (let i = 0; i < n; i++) {
        const r = (k: number) => rnd(f.seed + s * 31, i, k), life = 1.2 + r(3) * 0.55;
        if (t > life) continue;
        const an = i * 2.39996 + r(4) * 0.3, z = 1 - (2 * (i + 0.5)) / n, flat = shape === 'ring' ? 1 : shape === 'palm' ? 1 : Math.sqrt(1 - z * z);
        const v = (shape === 'palm' ? 300 : shape === 'ring' ? 330 : shape === 'double' && i % 3 === 0 ? 165 : 350) * spread * (0.94 + r(5) * 0.12) * flat;
        const vx = Math.cos(an) * v, vy = Math.sin(an) * v * (shape === 'ring' ? 0.42 : 1) - (shape === 'palm' ? 60 : 0);
        const p = (u: number) => { const d = (1 - Math.exp(-1.9 * u)) / 1.9; return [X + vx * d, Y + vy * d + 62 * u * u] as const; };
        const u0 = Math.max(0, t - back * (1 - pass / 3)), u1 = pass === 2 ? t : Math.max(0, t - back * (1 - (pass + 1) / 3)), A = p(u0), B = p(u1);
        if (t > life * 0.72 && i % 3 === 0 && Math.sin(t * 60 + i * 7) < 0) continue; // crackle
        c.moveTo(A[0], A[1]); c.lineTo(B[0], B[1]);
        if (pass === 2) heads.push(B[0], B[1], i);
      }
      const dim = Math.max(0, 1 - t / 1.75) ** 0.45;
      c.strokeStyle = pass === 2 && t < 0.16 ? '#FFFFFF' : color;
      c.lineWidth = (shape === 'palm' ? 5 : 2.9) * [0.5, 0.75, 1][pass] * (0.45 + 0.55 * dim);
      c.globalAlpha = f.a * dim * [0.4, 0.75, 1][pass];
      c.stroke();
    }
    c.globalAlpha = f.a * Math.max(0, 1 - t / 1.7);
    const dot = spark(shape === 'double' ? PINK : color), step = shape === 'palm' ? 3 : 9;
    for (let i = 0; i < heads.length; i += step) put(c, dot, heads[i], heads[i + 1], (shape === 'palm' ? 20 : 11) * (t > 1 ? 0.6 + 0.8 * rnd(i, Math.floor(f.t / 50)) : 1));
  });
  c.globalCompositeOperation = 'source-over';
};
