import { moneyOf } from '../creatorMoney';
import type { GiftCount } from './pieces';

export interface TableMoney {
  balance: number; heldThreads: number; nextClearAt: string | null; holdDays: number; payoutRate: number;
  receivedThreads: number; pendingThreads: number; paidThreads: number; paidOutCents: number;
}
export interface GiftTableData { received: GiftCount[]; held: GiftCount[]; money: TableMoney }

export interface Step extends GiftCount { to: 'held' | 'cleared'; /** Threads in that tray once this kind has landed. */ sum: number }

/** Threads to dollars, as the payout does it. */
export const usdOf = (threads: number, rate: number) => (threads / rate).toFixed(2);

/**
 * The order things land in, and the lines at the end. `steps` is only for the
 * eye: the figures at the end always come from moneyOf(). It is empty when the
 * gifts cannot be told apart truthfully (more on hold than is left).
 */
export function countUp(d: GiftTableData) {
  const m = d.money;
  const money = moneyOf(m);
  const onHold = new Map(d.held.map((g) => [g.type, g]));
  const cleared = d.received.map((g) => {
    const h = onHold.get(g.type);
    return { type: g.type, count: g.count - (h?.count ?? 0), threads: g.threads - (h?.threads ?? 0) };
  }).filter((g) => g.count > 0 || g.threads > 0);
  const land = (list: GiftCount[], to: Step['to']) => { let sum = 0; return list.map((g): Step => ({ ...g, to, sum: (sum += g.threads) })); };
  const steps = m.heldThreads > m.balance ? [] : [...land(d.held, 'held'), ...land(cleared, 'cleared')];

  const other = m.receivedThreads - m.paidThreads - m.pendingThreads - m.balance;
  /** Signed: these and `available` always add up to what was sent. */
  const lines = [
    { key: 'sent', label: "Gifts you've been sent", threads: m.receivedThreads },
    { key: 'paid', label: 'Paid out', threads: -m.paidThreads },
    { key: 'pending', label: 'On its way', threads: -m.pendingThreads },
    { key: 'other', label: 'Other changes', threads: -other },
    { key: 'held', label: 'On hold', threads: -money.held },
  ].filter((l) => l.key === 'sent' || l.threads !== 0);
  return { steps, lines, money, clearedThreads: cleared.reduce((n, g) => n + g.threads, 0) };
}
