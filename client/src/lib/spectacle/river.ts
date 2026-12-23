/** Hearts, joined into one current up the right side. Paid ones are the glossy heart; free taps are small and white. */
import { current, ease, type Box } from './path';
import { art, put, rnd, soft, sprite, turned } from './fx/sprites';

interface Drop { at: number; kind: 'paid' | 'tap' | 'rise'; type?: string; i: number }
const LIFE = 2400, TAPS = 18;
const white = () => sprite('tap', 48, 48, (c) => { c.scale(2, 2); const p = new Path2D('M12 21s-7.5-4.5-10-9.5A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 10 5.5C19.5 16.5 12 21 12 21z'); c.fillStyle = '#fff'; c.fill(p); c.strokeStyle = 'rgba(7,6,14,.4)'; c.lineWidth = 1; c.stroke(p); });

export class River {
  private drops: Drop[] = [];
  private traffic: number[] = [];
  private n = 0;
  cap = 64;
  /** Pieces it may draw this frame; the director's shows come first. */
  room = 64;
  paid(n: number, now: number) {
    for (let k = 0; k < n; k++) this.drops.push({ at: now + (n > 1 ? (k / n) * 900 : 0), kind: 'paid', i: ++this.n });
    this.traffic.push(...Array(Math.min(n, 24)).fill(now));
    this.trim(now);
  }
  tap(n: number, now: number) {
    for (let k = 0; k < Math.min(n, 12); k++) this.drops.push({ at: now + k * 60, kind: 'tap', i: ++this.n });
    this.trim(now);
  }
  rise(type: string, now: number) { this.drops.push({ at: now, kind: 'rise', type, i: ++this.n }); }
  private trim(now: number) {
    this.drops = this.drops.filter((d) => now - d.at < LIFE);
    let taps = this.drops.filter((d) => d.kind === 'tap').length;
    const paid = this.drops.filter((d) => d.kind === 'paid').length, mayTap = Math.max(4, Math.min(TAPS, this.cap - paid));
    this.drops = this.drops.filter((d) => d.kind !== 'tap' || taps-- <= mayTap);
    let over = this.drops.length - this.cap; // the newest give way: those already moving are never snatched
    for (let k = this.drops.length - 1; k >= 0 && over > 0; k--) if (this.drops[k].kind === 'paid' && this.drops[k].at > now - 60) { this.drops.splice(k, 1); over--; }
    while (this.drops.length > this.cap) this.drops.shift();
  }
  get busy() { return this.drops.length > 0; }
  get size() { return this.drops.length; }
  clear() { this.drops = []; this.traffic = []; }

  draw(c: CanvasRenderingContext2D, b: Box, now: number, calm: boolean, still: boolean) {
    this.drops = this.drops.filter((d) => now - d.at < (still ? 1600 : LIFE));
    this.traffic = this.traffic.filter((t) => now - t < 5000);
    if (!this.drops.length) return;
    const flow = Math.min(1, this.traffic.length / 70), top = b.T + 80 * b.vs, img = art('/gifts/thumbs/heart.png');
    if (flow > 0.12 && !still) { // the more there are, the more the current itself glows
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.5 * flow * (calm ? 0.5 : 1);
      for (let k = 0; k < 8; k++) { const y = b.E - (k / 7) * (b.E - top); put(c, soft('#FF2866'), current(b, y, now), y, 130, 150); }
      c.globalCompositeOperation = 'source-over';
    }
    const list = this.drops.slice(-(calm ? Math.min(20, this.room) : this.room)).sort((x, y) => (x.i % 3) - (y.i % 3));
    for (const d of list) {
      const age = now - d.at;
      if (age < 0) continue;
      const r = (k: number) => rnd(d.i, k), depth = d.i % 3, k = still ? 0.15 + 0.6 * r(9) : Math.min(1, (age / LIFE) * (0.86 + depth * 0.09)), y = b.E + 12 - k * (b.E - top);
      const x = still ? b.W - 30 - r(1) * 60 : current(b, y, now) + (r(1) * 44 - 22) * b.s * Math.min(1, k * 4), tilt = still ? 0 : 0.36 * Math.cos(2 * Math.PI * (y / 210 + now / 3100)) + (r(2) - 0.5) * 0.3;
      const fade = still ? Math.min(1, age / 120, (1600 - age) / 300) : Math.min(1, k * 9) * (1 - ease((k - 0.7) / 0.3));
      c.globalAlpha = Math.max(0, fade) * (calm ? 0.6 : 1) * (d.kind === 'paid' ? [0.72, 0.92, 1][depth] : 0.95);
      const beat = 1 + 0.06 * Math.sin(now / 95 + d.i), end = 1 - 0.3 * ease((k - 0.7) / 0.3);
      if (d.kind === 'rise') { const g = art(`/gifts/thumbs/${d.type}.png`); if (g) turned(c, g, x, y, 48, 48, tilt * 0.4); continue; }
      if (d.kind === 'tap') { const s = 14 + r(3) * 4; turned(c, white(), x, y, s, s, tilt, end, end); continue; }
      if (!img) continue;
      const s = ([19, 27, 36][depth] + r(3) * 7) * b.s * b.vs * (1 + 0.12 * flow) * beat * end * Math.min(1, 0.4 + k * 6);
      if (depth === 2) { const g = c.globalAlpha; c.globalAlpha = g * 0.55; put(c, soft('#FF5C93'), x, y, s * 2.1); c.globalAlpha = g; }
      turned(c, img, x, y, s, s, tilt);
    }
  }
}
