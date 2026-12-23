/** How each gift celebrates: its colours, times and words. The only place for these numbers. */
import { getGift } from '../liveEffects/catalog';

export const BIG = 300;
/** Never more pieces than this in one frame, whatever happens. */
export const MAX_PIECES = 420;

export interface Look {
  colors: string[];
  /** Light behind the gift: colour, distance 0 to 1, strength. */
  glow: [string, number, number][];
  banner: { from: string; to: string; ink: string };
  /** ms: the whole thing, how long the gift shows before it leaves, and how long it takes to go up. */
  ms: number; show: number; up: number;
  haptic: null | 'light' | 'medium' | 'heavy';
  pieces: number;
  /** "Ava [gave] Theo [a Rose]", or "Ava [put a Spotlight on] Theo". */
  verb: string; after?: string;
}
const W = '#FFFFFF', DARK = '#1C1303';
export const LOOKS: Record<string, Look> = {
  heart: { colors: ['#FF2866', '#FF7AA8', '#FFC2D6'], glow: [['#FFD3E0', 0, 0.95], ['#FF2866', 0.38, 0.6], ['#8A1048', 0.72, 0.22], ['#8A1048', 1, 0]], banner: { from: '#7A0F3F', to: '#C2185B', ink: W }, ms: 2600, show: 300, up: 1700, haptic: null, pieces: 8, verb: 'sent' },
  rose: { colors: ['#FF2A3D', '#FF6A4D', '#FFC0A3'], glow: [['#FFF1E4', 0, 1], ['#FFB090', 0.16, 0.92], ['#FF4A3E', 0.38, 0.7], ['#E8293F', 0.6, 0.36], ['#7A0F5A', 0.82, 0.14], ['#7A0F5A', 1, 0]], banner: { from: '#8E0E22', to: '#D3213A', ink: W }, ms: 3500, show: 1100, up: 1700, haptic: 'light', pieces: 34, verb: 'gave' },
  outfit: { colors: ['#FFE27A', '#FFF6D0', '#7FB2FF'], glow: [['#FFFBE6', 0, 1], ['#FFD84D', 0.32, 0.72], ['#4C8DFF', 0.62, 0.36], ['#2457C5', 0.82, 0.16], ['#2457C5', 1, 0]], banner: { from: '#123A8C', to: '#2457C5', ink: W }, ms: 3600, show: 1300, up: 1600, haptic: 'light', pieces: 110, verb: 'gave' },
  spotlight: { colors: ['#FFF1D6', '#FFB45A', '#8A3F08'], glow: [['#FFFFFF', 0, 0.9], ['#FFE0A8', 0.24, 0.6], ['#FF9A3D', 0.55, 0.26], ['#FF9A3D', 1, 0]], banner: { from: '#3A1B06', to: '#8A3F08', ink: W }, ms: 4700, show: 3000, up: 1150, haptic: 'light', pieces: 37, verb: 'put', after: 'on' },
  fireworks: { colors: ['#FFD25A', '#FF3FD0', '#3FD8FF', '#7CFF8A', '#FFFFFF'], glow: [['#FFFFFF', 0, 0.95], ['#FF8A3D', 0.35, 0.55], ['#F038FF', 0.7, 0.22], ['#F038FF', 1, 0]], banner: { from: '#2A0F5E', to: '#5B1FB0', ink: W }, ms: 4900, show: 900, up: 1000, haptic: 'medium', pieces: 360, verb: 'lit', after: 'for' },
  crown: { colors: ['#F5C044', '#FFE9A8', '#A86A12'], glow: [['#FFF4CC', 0, 0.95], ['#F5C044', 0.36, 0.55], ['#E08A1E', 0.7, 0.18], ['#E08A1E', 1, 0]], banner: { from: '#F5C044', to: '#FFDF8A', ink: DARK }, ms: 5400, show: 2300, up: 1700, haptic: 'medium', pieces: 56, verb: 'gave' },
  halo: { colors: ['#FFFFFF', '#FFF0C2', '#F5C044'], glow: [['#FFFFFF', 0, 0.8], ['#FFE9B0', 0.36, 0.5], ['#F5C044', 0.7, 0.2], ['#F5C044', 1, 0]], banner: { from: '#FFE3A6', to: '#FFF6E2', ink: DARK }, ms: 5900, show: 2600, up: 1700, haptic: 'medium', pieces: 28, verb: 'put', after: 'on' },
  diamond: { colors: ['#22E0D6', '#BFFFF8', '#FFFFFF'], glow: [['#FFFFFF', 0, 0.95], ['#9FFFF6', 0.24, 0.7], ['#22A6C9', 0.5, 0.36], ['#5B3BD6', 0.78, 0.16], ['#5B3BD6', 1, 0]], banner: { from: '#053B45', to: '#0B7F86', ink: W }, ms: 6800, show: 3500, up: 1700, haptic: 'heavy', pieces: 35, verb: 'gave' },
};
export const BANDS = ['#FF4D6D', '#FF9F45', '#FFE45C', '#5CFF9D', '#4DC9FF', '#6C7BFF', '#C86BFF'];
export const lookOf = (id: string): Look => LOOKS[id] ?? LOOKS.heart;

/** Ten are more than one, ninety-nine more again. */
export const more = (count: number) => (count >= 99 ? { pieces: 1.8, ms: 1200, size: 1.15 } : count >= 10 ? { pieces: 1.4, ms: 600, size: 1 } : { pieces: 1, ms: 0, size: 1 });
export const piecesOf = (id: string, count: number, level = 1) => Math.min(MAX_PIECES, Math.round(lookOf(id).pieces * more(count).pieces * level));

/** "a Rose", "10 Roses", "Fireworks", "10 Fireworks" */
export function many(id: string, count: number) {
  const label = getGift(id).label, s = /s$/.test(label);
  return count > 1 ? `${count.toLocaleString()} ${s ? label : `${label}s`}` : s ? label : `a ${label}`;
}
/** The banner in four parts, so a long name can be cut without ever cutting the gift. */
export function say(id: string, count: number, giver: string, host: string) {
  const l = lookOf(id), what = many(id, count);
  return l.after ? { giver, mid: `${l.verb} ${what} ${l.after}`, host, end: '' } : { giver, mid: l.verb, host, end: what };
}
export const sentence = (p: ReturnType<typeof say>) => [p.giver, p.mid, p.host, p.end].filter(Boolean).join(' ');
