/** Art made once and reused. Nothing here runs per frame except the look-up. */
import type { Box } from '../path';

export interface Fx {
  /** ms since it began. */
  t: number; seed: number; box: Box;
  /** Pieces to draw. */
  n: number;
  /** Strength of the whole effect. */
  a: number;
  /** Where the gift is now, where it rests, and which way it faces (-1 to 1). */
  hero: { x: number; y: number; size: number; alpha: number; face: number };
  at: { x: number; y: number; size: number };
  /** When the gift leaves and is gone, ms. */
  leave: number; gone: number;
  /** Only the pieces: a repeat joined in. */
  wave: boolean;
  /** One frame for people who asked for less motion: no flashes. */
  still?: boolean;
}
export type Draw = (c: CanvasRenderingContext2D, f: Fx) => void;

export const rnd = (seed: number, i: number, k = 0) => { const x = Math.sin(seed * 12.9898 + i * 78.233 + k * 37.719) * 43758.5453; return x - Math.floor(x); };
const made = new Map<string, HTMLCanvasElement>();
export function sprite(key: string, w: number, h: number, paint: (c: CanvasRenderingContext2D) => void) {
  let s = made.get(key);
  if (!s) { s = document.createElement('canvas'); s.width = w; s.height = h; const c = s.getContext('2d'); if (c) paint(c); made.set(key, s); }
  return s;
}
export const freeSprites = () => { made.forEach((s) => { s.width = 0; }); made.clear(); };
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Per-pixel light with a touch of noise, so a wide soft glow never shows bands. */
export function light(key: string, w: number, h: number, at: (u: number, v: number) => [number, number, number, number]) {
  return sprite(key, w, h, (c) => {
    const d = c.createImageData(w, h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      const [r, g, b, a] = at((x + 0.5) / w, (y + 0.5) / h);
      d.data[i] = r; d.data[i + 1] = g; d.data[i + 2] = b;
      d.data[i + 3] = a <= 0 ? 0 : Math.max(0, a * 255 + Math.random() * 1.6 - 0.8);
    }
    c.putImageData(d, 0, 0);
  });
}
export function glow(key: string, stops: [string, number, number][]) {
  const s = stops.map(([c, at, a]) => [...rgb(c), at, a]);
  return light(`glow ${key}`, 160, 160, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    if (r >= 1) return [0, 0, 0, 0];
    let i = 1; while (i < s.length - 1 && s[i][3] < r) i++;
    const p = s[i - 1], q = s[i], k = Math.max(0, Math.min(1, (r - p[3]) / (q[3] - p[3] || 1)));
    return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k, p[4] + (q[4] - p[4]) * k];
  });
}
/** One colour, white-hot in the middle. */
export const spark = (color: string) => glow(`spark ${color}`, [['#FFFFFF', 0, 1], ['#FFFFFF', 0.1, 0.95], [color, 0.26, 0.6], [color, 0.6, 0.12], [color, 1, 0]]);
export const soft = (color: string) => glow(`soft ${color}`, [[color, 0, 0.8], [color, 0.4, 0.34], [color, 0.75, 0.07], [color, 1, 0]]);
export function put(c: CanvasRenderingContext2D, s: CanvasImageSource, x: number, y: number, w: number, h = w) { c.drawImage(s, x - w / 2, y - h / 2, w, h); }
export function turned(c: CanvasRenderingContext2D, s: CanvasImageSource, x: number, y: number, w: number, h: number, rot: number, sx = 1, sy = 1) {
  c.save(); c.translate(x, y); c.rotate(rot); c.scale(sx, sy); c.drawImage(s, -w / 2, -h / 2, w, h); c.restore();
}
/** Four-point glint. */
export const glint = () => sprite('glint', 96, 96, (c) => {
  c.translate(48, 48);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 48); g.addColorStop(0, '#fff'); g.addColorStop(0.5, 'rgba(255,255,255,.75)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.beginPath();
  for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2; c.lineTo(Math.cos(a) * 48, Math.sin(a) * 48); c.lineTo(Math.cos(a + Math.PI / 4) * 5, Math.sin(a + Math.PI / 4) * 5); }
  c.fill();
});
/** A line of light, thick at the head on the right, gone at the left. */
export const comet = (color: string) => { const [r, g, b] = rgb(color); return light(`comet ${color}`, 200, 16, (u, v) => { const y = Math.abs(v - 0.5) * 2, w = Math.max(0.05, u ** 1.5), e = Math.max(0, 1 - (y / w) ** 2), hot = u * e; return [r + (255 - r) * hot, g + (255 - g) * hot, b + (255 - b) * hot, e * u ** 1.7]; }); };
/** Colour coming in from one side of the picture. */
export const wash = (color: string) => { const [r, g, b] = rgb(color); return light(`wash ${color}`, 128, 8, (u) => [r, g, b, (1 - u) ** 2.2]); };
export function sides(c: CanvasRenderingContext2D, box: Box, color: string, w: number, a: number, left = true) {
  if (a <= 0) return;
  c.globalAlpha = a;
  if (left) c.drawImage(wash(color), 0, 0, w, box.E);
  c.save(); c.translate(box.W, 0); c.scale(-1, 1); c.drawImage(wash(color), 0, 0, w, box.E); c.restore();
}
const arts = new Map<string, HTMLImageElement>();
export function art(url: string) {
  let i = arts.get(url);
  if (!i) { i = new Image(); i.src = url; arts.set(url, i); }
  return i.complete && i.naturalWidth ? i : null;
}
