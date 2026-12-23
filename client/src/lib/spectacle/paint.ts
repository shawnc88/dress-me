/** One frame of everything on the picture, on one canvas. */
import type { Act } from './director';
import { BIG, lookOf, MAX_PIECES, piecesOf } from './looks';
import { ease, faceZone, span, type Box, type Plan, type Pos } from './path';
import { beam } from './fx/beam';
import { coins } from './fx/coins';
import { petals } from './fx/petals';
import { prism } from './fx/prism';
import { ring } from './fx/ring';
import { shells } from './fx/shells';
import { sparks } from './fx/sparks';
import { glow, light, put, type Draw } from './fx/sprites';
import type { River } from './river';

const FX: Record<string, Draw> = { rose: petals, outfit: sparks, spotlight: beam, fireworks: shells, crown: coins, halo: ring, diamond: prism };
const hole = () => light('hole', 128, 128, (u, v) => { const r = Math.hypot(u - 0.5, v - 0.5) * 2; return [0, 0, 0, 1 - ease((r - 0.62) / 0.38)]; });
const dark = () => light('dark', 128, 128, (u, v) => { const r = Math.hypot(u - 0.5, (v - 0.45) * 0.92) * 2; return [7, 6, 14, 0.68 * ease((r - 0.42) / 0.75)]; });

export interface Scene { act: Act; plan: Plan; pos: Pos; face: number; seed: number }
export interface Level { dpr: number; pieces: number; river: number; glow: boolean; model: boolean }
export const LEVELS: Level[] = [
  { dpr: 2, pieces: 1, river: 64, glow: true, model: true }, { dpr: 1.5, pieces: 0.6, river: 40, glow: true, model: true }, { dpr: 1, pieces: 0.35, river: 24, glow: true, model: false },
];
/** How many pieces each show gets this frame. Together with the river, never over the cap. */
export function shares(acts: { type: string; count: number; waves: number }[], river: number, level: number) {
  const want = acts.map((a) => piecesOf(a.type, a.count, level) * (1 + Math.min(3, a.waves) * 0.5)), all = want.reduce((x, y) => x + y, 0), k = Math.min(1, (MAX_PIECES - river) / Math.max(1, all));
  return acts.map((a) => Math.floor(piecesOf(a.type, a.count, level) * k));
}

export function paint(c: CanvasRenderingContext2D, b: Box, scenes: Scene[], river: River, now: number, level: Level, still = false) {
  c.save();
  if (!b.solo) { c.beginPath(); c.moveTo(0, 0); c.lineTo(b.W, 0); c.arcTo(b.W, b.E, 0, b.E, 28); c.arcTo(0, b.E, 0, 0, 28); c.closePath(); c.clip(); }
  const calm = scenes.some((s) => s.act.big && s.act.cut === null);
  river.room = Math.min(level.river, calm ? 20 : 64);
  const n = shares(scenes.map((s) => ({ type: s.act.gift.type, count: s.act.count, waves: s.act.waves.length })), Math.min(river.size, river.room), level.pieces);
  let clear = 0;
  scenes.forEach((s, i) => {
    const { act, plan, pos } = s, id = act.gift.type, look = lookOf(id), fx = FX[id], end = act.end - act.start, t = still ? Math.min(look.ms * 0.42, 2000) : now - act.start, real = now - act.start;
    let a = act.cut === null ? 1 : 1 - ease(span(now, act.cut, act.cut + (act.big ? 240 : 180)));
    if (still) a = Math.min(1, real / 120) * (1 - span(real, end - 300, end));
    const dim = (act.gift.total >= BIG || id === 'spotlight') && !b.solo ? a * ease(real / 260) * (1 - ease(span(real, end - 900, end - 200))) : 0;
    if (dim > 0) { c.globalAlpha = dim; c.drawImage(dark(), 0, 0, b.W, b.E); }
    if (!fx || a <= 0) return;
    const hero = { x: pos.x, y: pos.y, size: plan.size * Math.max(0.3, pos.scale), alpha: pos.alpha, face: s.face }, at = { ...plan.at, size: plan.size };
    const leave = act.leave - act.start, base = { seed: s.seed, box: b, a, hero, at, leave, gone: act.cut === null ? leave + plan.sideMs + plan.upMs : -1, still };
    fx(c, { ...base, t, n: n[i], wave: false });
    act.waves.slice(-3).forEach((w, k) => fx(c, { ...base, t: t - w, n: Math.floor(n[i] * 0.5), wave: true, seed: s.seed + k + 1 }));
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    clear = Math.max(clear, id === 'spotlight' || id === 'fireworks' ? 0.68 : 0.9);
  });
  if (clear > 0 && !b.solo) { // the face stays theirs
    const f = faceZone(b);
    c.globalCompositeOperation = 'destination-out'; c.globalAlpha = clear;
    c.drawImage(hole(), f.x - f.rx * 1.3, f.y - f.ry * 1.25, f.rx * 2.6, f.ry * 2.5);
    c.globalCompositeOperation = 'source-over';
  }
  river.draw(c, b, now, calm, still);
  if (level.glow) for (const s of scenes) {
    const id = s.act.gift.type;
    if (id === 'rose' && !still) continue; // it brings its own, brighter
    c.globalAlpha = s.pos.alpha * (0.92 + 0.08 * Math.sin(now / 255));
    put(c, glow(id, lookOf(id).glow), s.pos.x, s.pos.y, s.plan.size * Math.max(0.3, s.pos.scale) * 1.9);
  }
  c.restore();
}

/** Steps down when this phone can't keep up, and never back up in the same room. */
export class Quality {
  at: number;
  private gaps: number[] = []; private work = 0; private usual = 0;
  constructor(at = 0) { this.at = at; }
  get level() { return LEVELS[this.at]; }
  frame(gap: number, ms: number): boolean {
    if (gap <= 0 || gap > 400) return false;
    this.gaps.push(gap); this.work += ms;
    if (this.gaps.length < 40) return false;
    // Low Power Mode runs at a steady 30: late is judged against this phone's own pace.
    if (!this.usual) this.usual = Math.max(15, [...this.gaps].sort((a, b) => a - b)[14]);
    const late = this.gaps.filter((g) => g > this.usual * 1.5).length / 40, mean = this.work / 40;
    this.gaps = []; this.work = 0;
    if (this.at < 2 && (mean > 5 || late > 0.15)) { this.at++; return true; }
    return false;
  }
}
