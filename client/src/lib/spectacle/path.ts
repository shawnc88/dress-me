/** Where things go. All in px from the picture's top left; times in ms. */
export interface Box {
  W: number;
  /** The picture's bottom edge. */
  E: number;
  /** The bottom of the header. */
  T: number;
  H: number;
  /** Sideways scale, and size scale on a short picture. */
  s: number; vs: number;
  /** Full screen with no face to keep clear. */
  solo: boolean;
}
export interface Pt { x: number; y: number }
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const ease = (k: number) => { const c = clamp(k, 0, 1); return c * c * (3 - 2 * c); };
export const out = (k: number) => 1 - (1 - clamp(k, 0, 1)) ** 3;
export const span = (t: number, a: number, b: number) => clamp((t - a) / (b - a), 0, 1);

export function makeBox(W: number, E: number, safe: number, solo = false, head?: number): Box {
  const T = head ?? (solo ? safe + 8 : safe + 60), H = Math.max(120, E - T);
  return { W, E, T, H, s: clamp(W / 390, 0.82, 1.1), vs: H < 300 ? Math.max(0.75, H / 300) : 1, solo };
}
/** Nothing solid ever stops or passes in here. */
export const faceZone = (b: Box) => ({ x: b.W / 2, y: b.T + 0.42 * b.H, rx: 0.27 * b.W, ry: 0.36 * b.H });
export const inFace = (b: Box, p: Pt) => { const f = faceZone(b); return ((p.x - f.x) / f.rx) ** 2 + ((p.y - f.y) / f.ry) ** 2 < 1; };

export type Kind = 'lead' | 'small' | 'drop' | 'big' | 'solo';
export interface Plan { kind: Kind; size: number; from: Pt; at: Pt; end: Pt; inMs: number; sideMs: number; upMs: number; stay: boolean; endScale: number; arc: number }
export interface Pos { x: number; y: number; scale: number; alpha: number; turn: number; phase: 'in' | 'show' | 'out' | 'gone' }

const bow = (a: number, m: number, z: number, e: number) => (1 - e) * (1 - e) * a + 2 * (1 - e) * e * m + e * e * z;
export function planHero(b: Box, kind: Kind, o: { x?: number; up: number; raise?: number; grow?: number; stay?: boolean; at?: Pt; size?: number }): Plan {
  const k = b.s * b.vs, size = (o.size ?? (kind === 'big' ? 164 : kind === 'lead' ? 88 : 112)) * (o.size ? 1 : k) * (o.grow ?? 1);
  const lift = o.raise ?? 0;
  const at = o.at ?? (kind === 'big' ? { x: b.W - 96 * k, y: b.E - 92 * k - lift } : { x: b.W - 66 * b.s, y: b.E - (kind === 'lead' ? 84 : 124 * b.vs) - lift });
  const from = kind === 'drop' ? { x: at.x, y: Math.min(at.y - 60, b.T + 0.2 * b.H) } : { x: o.x ?? 42, y: b.E - 20 };
  // Thrown in an arc, as high as it can go without crossing the face.
  let arc = Math.max(Math.min(from.y, at.y) - 46, at.y - 70);
  const crosses = () => { for (let e = 0; e <= 1; e += 0.02) if (inFace(b, { x: mix(from.x, at.x, e), y: bow(from.y, arc, at.y, e) - 2 })) return true; return false; };
  if (!b.solo && kind !== 'drop') while (arc < b.E + 120 && crosses()) arc += 6;
  return {
    arc, kind, size, from, at, end: { x: b.solo ? at.x : b.W - 52 * b.s, y: b.solo ? b.T + 60 : Math.min(at.y - 40, b.T + 96 * b.vs) },
    inMs: kind === 'big' ? 620 : 520, sideMs: kind === 'big' ? 600 : 0, upMs: o.up, stay: !!o.stay, endScale: kind === 'big' ? 96 / 164 : 0.85,
  };
}
/** `leave` = when it starts going. `quick` = something bigger needs the place. */
export function heroPos(p: Plan, t: number, leave: number, quick = false): Pos {
  const { at, from, end } = p;
  const show = (u: number): Pos => {
    if (u < p.inMs) {
      const k = clamp(u / p.inMs, 0, 1);
      if (p.kind === 'drop') { // falls, strikes the edge, and bounces back up into place
        const hit = at.y + p.size * 0.42;
        return { x: at.x, y: mix(from.y, hit, k * k), scale: 0.9, alpha: Math.min(1, k * 5), turn: -30 * (1 - k), phase: 'in' };
      }
      const e = out(k), y = bow(from.y, p.arc, at.y, e);
      return { x: mix(from.x, at.x, e), y, scale: mix(0.3, 1, e) + Math.sin(k * Math.PI) * 0.12, alpha: Math.min(1, k * 4), turn: 0, phase: 'in' };
    }
    const v = u - p.inMs, slide = p.stay ? 0 : 14 * ease(v / 2400);
    let y = at.y + Math.sin(v / 620) * 3, turn = 0;
    if (p.kind === 'drop') { const k = ease(v / 420); y = mix(at.y + p.size * 0.42, y, k); turn = 360 * out(v / 700); }
    return { x: at.x + slide, y, scale: p.kind === 'drop' ? mix(0.9, 1, ease(v / 420)) : 1, alpha: 1, turn, phase: 'show' };
  };
  if (p.stay || t < leave) return show(t);
  const a = show(leave), v = t - leave, f = quick ? 0.55 : 1, side = p.sideMs * f, up = p.upMs * f;
  if (v >= side + up) return { x: end.x, y: end.y, scale: 0, alpha: 0, turn: a.turn, phase: 'gone' };
  const e1 = ease(side ? v / side : v / 500), u = clamp((v - side * 0.75) / (side * 0.25 + up), 0, 1), rise = u * u * (2 - u);
  return {
    x: mix(a.x, end.x, e1) + Math.sin(u * Math.PI * 2) * 7 * (p.kind === 'solo' ? 0 : 1), y: mix(a.y, end.y, rise),
    scale: mix(a.scale, p.endScale * (1 - 0.15 * ease((u - 0.6) / 0.4)), side ? e1 : u), alpha: 1 - ease((u - 0.58) / 0.42), turn: a.turn, phase: 'out',
  };
}
export const leaveMs = (p: Plan, quick = false) => (p.sideMs + p.upMs) * (quick ? 0.55 : 1);

/** The river's current: one S, up the right side. */
export const current = (b: Box, y: number, t: number) => b.W - 58 * b.s + 24 * b.s * Math.sin(2 * Math.PI * (y / 210 + t / 3100));

export interface Rect { left: number; top: number; right: number; bottom: number }
export const meets = (a: Rect, b: Rect, pad = 8) => a.left - pad < b.right && a.right + pad > b.left && a.top - pad < b.bottom && a.bottom + pad > b.top;
/** How far up the resting place must move so it is not on a control. Null: there is no clear place, so do not stop. */
export function clearLift(b: Box, at: Pt, size: number, controls: Rect[]): number | null {
  for (let up = 0; up <= Math.min(180, b.H * 0.4); up += 12) {
    const r = { left: at.x - size / 2, right: at.x + size / 2, top: at.y - up - size / 2, bottom: at.y - up + size / 2 };
    if (r.top > b.T && !controls.some((c) => meets(r, c))) return up;
  }
  return null;
}
