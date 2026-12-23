import { LOOKS } from '../looks';
import { ease, span } from '../path';
import { glow, put, rnd, sides, sprite, turned, type Draw } from './sprites';

/** Curved, cupped, with a fold down the middle. The back is paler. */
const petal = (shape: number, back: boolean) => sprite(`petal ${shape} ${back}`, 72, 84, (c) => {
  const w = [30, 25, 33][shape], tip = [6, 2, 12][shape];
  c.translate(36, 80);
  c.beginPath(); c.moveTo(0, 0);
  c.bezierCurveTo(-w * 1.25, -22, -w * 1.1, -70, -tip, -74); c.quadraticCurveTo(0, -66, tip, -74); c.bezierCurveTo(w * 1.1, -70, w * 1.25, -22, 0, 0);
  const g = c.createLinearGradient(-w, -70, w * 0.6, 0);
  (back ? ['#FFE3D2', '#FF9C86', '#E2455A'] : ['#FF7C5E', '#F22B43', '#8E0A2C']).forEach((k, i) => g.addColorStop(i / 2, k));
  c.fillStyle = g; c.fill(); c.clip();
  const s = c.createLinearGradient(-w, 0, w, 0); s.addColorStop(0, 'rgba(255,232,214,.5)'); s.addColorStop(0.4, 'rgba(255,200,180,0)'); s.addColorStop(0.55, 'rgba(70,0,24,.34)'); s.addColorStop(0.72, 'rgba(255,180,160,.12)'); s.addColorStop(1, 'rgba(70,0,24,.3)');
  c.fillStyle = s; c.fillRect(-40, -84, 80, 90);
});

/** Rose: the bloom opens into light, then petals come away and fall. */
export const petals: Draw = (c, f) => {
  const { box: b, at, hero } = f, t = f.t / 1000, floor = b.E - 3;
  if (!f.wave) {
    const open = 0.4 + 0.85 * ease(span(f.t, 380, 760)) - 0.22 * ease(span(f.t, 760, 1100)), fade = 1 - ease(span(f.t, 2500, 3500));
    c.globalCompositeOperation = 'lighter';
    sides(c, b, '#FF4A3E', b.W * 0.5, 0.42 * open * fade * f.a, false);
    c.globalAlpha = Math.min(1, 0.9 * open) * hero.alpha * f.a;
    put(c, glow('rose', LOOKS.rose.glow), hero.x, hero.y - hero.size * 0.2, hero.size * 2.7 * open);
    c.globalCompositeOperation = 'source-over';
  }
  for (let i = 0; i < f.n; i++) {
    const r = (k: number) => rnd(f.seed, i, k), burst = i % 5 < 3, left = i % 5 === 2 || i % 10 === 9;
    const age = t - (burst ? 0.42 + r(0) * 0.35 : 0.3 + r(0) * 1.1);
    if (age <= 0) continue;
    const vt = 100 + r(1) * 70, kd = 1.7, e = 1 - Math.exp(-kd * age);
    const x0 = burst ? at.x : left ? 6 + r(2) * b.W * 0.15 : b.W - 6 - r(2) * b.W * 0.24;
    const y0 = burst ? at.y - at.size * 0.3 : b.T + r(3) * b.H * 0.5;
    const dx = burst ? (left ? 20 + r(2) * b.W * 0.3 - x0 : (r(2) - 0.6) * 170) : 0, vy = burst ? -(130 + r(4) * 210) : 0;
    const fall = (u: number) => y0 + ((vy - vt) * (1 - Math.exp(-kd * u))) / kd + vt * u;
    const land = Math.max(0.1, (floor - y0 - (vy - vt) / kd) / vt), u = Math.min(age, land), down = age - u;
    const sway = 18 * Math.sin(u * (3.2 + r(5) * 1.6) + r(6) * 6.3) * Math.min(1, u);
    const x = Math.min(b.W - 4, x0 + dx * (burst ? (down > 0 ? 1 - Math.exp(-kd * land) : e) : 0) + sway) + (left ? -1 : 1) * 10 * (1 - Math.exp(-3 * down));
    const flip = down > 0 ? 0.9 : Math.cos(age * (3.4 + r(7) * 3) + r(8) * 6.3), size = 13 + r(9) * 13;
    c.globalAlpha = f.a * Math.min(1, age * 6) * (1 - ease(down / 0.55)) * (1 - span(f.t, f.gone, f.gone + 500));
    if (c.globalAlpha <= 0.01) continue;
    turned(c, petal(i % 3, flip < 0), x, down > 0 ? floor - 3 : fall(u), size, size * 1.17, r(10) * 6.3 + sway * 0.05 + u * 0.7, Math.max(0.12, Math.abs(flip)), down > 0 ? 0.45 : 1);
  }
};
