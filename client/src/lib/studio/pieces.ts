import { GIFTS, getGift } from '../liveEffects/catalog';
import { TABLE_MAX } from '../touch/constants';

/** Gifts of one kind, as the server counts them. */
export interface GiftCount { type: string; count: number; threads: number }

const s = (label: string, n: number) => (n === 1 || /s$/.test(label) ? label : `${label}s`);
/** "1 Rose", "20 Roses", "3 Fireworks" */
export const countWords = (type: string, n: number) => `${n.toLocaleString('en-US')} ${s(getGift(type).label, n)}`;
export const total = (gifts: GiftCount[]) => gifts.reduce((n, g) => n + g.count, 0);
export const isKnownGift = (type: string) => GIFTS.some((g) => g.id === type);

/** Collision size: half of what can be seen of the picture at the table's size, not of its file. */
const RADIUS: Record<string, number> = { heart: 26, rose: 24, outfit: 26, spotlight: 20, crown: 27, halo: 28, fireworks: 30, diamond: 26 };
export const radiusOf = (type: string) => RADIUS[type] ?? 24;
export const artOf = (type: string) => (type === 'fireworks' ? 60 : 76);

/** How many fit without the pile reaching the ceiling. */
export const roomFor = (width: number, height: number) =>
  Math.max(1, Math.min(TABLE_MAX, Math.floor((width / 52) * ((height - 26) / 48) * 0.65)));

/**
 * What stands on the table. Up to `max`: one piece for each gift. More than
 * that: every kind keeps at least one and the rest is shared by count. Never
 * more of a kind than they were really sent.
 */
export function piecesFor(gifts: GiftCount[], max = TABLE_MAX): { type: string; n: number }[] {
  const real = gifts.filter((g) => g.count > 0).slice(0, max);
  const all = total(real);
  if (all <= max) return real.map((g) => ({ type: g.type, n: g.count }));
  const spare = max - real.length;
  const rest = all - real.length; // everything beyond the first of each kind
  const share = real.map((g) => { const x = ((g.count - 1) / rest) * spare; return { type: g.type, n: 1 + Math.floor(x), left: x % 1, cap: g.count }; });
  let open = max - share.reduce((n, g) => n + g.n, 0);
  for (const g of [...share].sort((a, b) => b.left - a.left)) if (open > 0 && g.n < g.cap) { g.n++; open--; }
  return share.map(({ type, n }) => ({ type, n }));
}
