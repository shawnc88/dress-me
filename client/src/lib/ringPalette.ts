// Colours for the revolving ring around a creator's picture. Teal is the
// house colour; around a holiday the ring picks up that holiday's colours.

const TEAL = '#19E3D1';

interface Season {
  name: string;
  /** Inclusive [month, day] range. May wrap the new year. */
  from: [number, number];
  to: [number, number];
  colors: string[];
}

const SEASONS: Season[] = [
  { name: 'new-year', from: [12, 27], to: [1, 2], colors: ['#F5C044', '#FFFFFF', '#8B6CFF', TEAL] },
  { name: 'valentine', from: [2, 7], to: [2, 14], colors: ['#FF5C8A', '#FF2D55', '#FFC2D4', TEAL] },
  { name: 'st-patrick', from: [3, 15], to: [3, 17], colors: ['#2BD67B', '#0E9F6E', '#F5C044', TEAL] },
  { name: 'july-fourth', from: [7, 1], to: [7, 4], colors: ['#FF3B4E', '#FFFFFF', '#3B82F6', '#FFFFFF'] },
  { name: 'halloween', from: [10, 20], to: [10, 31], colors: ['#FF7A1A', '#8B3DFF', '#FFB347', '#3A0CA3'] },
  { name: 'thanksgiving', from: [11, 20], to: [11, 28], colors: ['#F59E0B', '#EA580C', '#B45309', '#FCD34D'] },
  { name: 'holidays', from: [12, 1], to: [12, 26], colors: [TEAL, '#F5C044', '#FF3B4E', '#2BD67B'] },
];

const EVERYDAY = [TEAL, '#6FF3FF', '#F5C044', '#12B8C9'];
/** Someone who is live right now always gets the live colours. */
export const LIVE_RING = ['#FF3040', '#FF7A3D', '#FF2D9A', '#FF3040'];

function inRange(m: number, d: number, s: Season) {
  const v = m * 100 + d;
  const a = s.from[0] * 100 + s.from[1];
  const b = s.to[0] * 100 + s.to[1];
  return a <= b ? v >= a && v <= b : v >= a || v <= b;
}

export function ringColors(date: Date = new Date()): string[] {
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return SEASONS.find((s) => inRange(m, d, s))?.colors ?? EVERYDAY;
}

/** A conic gradient that closes on its first colour, so the spin has no seam. */
export function ringGradient(colors: string[]): string {
  return `conic-gradient(from 0deg, ${[...colors, colors[0]].join(', ')})`;
}
