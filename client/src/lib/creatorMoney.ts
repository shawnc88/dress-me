export interface MoneyIn {
  balance: number;
  heldThreads?: number | null;
  /** Threads to one dollar, from the server. */
  payoutRate: number;
}

/**
 * What a creator can take out now and what is still on hold. The only place
 * these are worked out: the studio, Count my money and Earnings all read this.
 * Gifts pay the full rate; the membership share never applies here.
 */
export function moneyOf(p: MoneyIn) {
  const held = Math.min(p.heldThreads ?? 0, p.balance);
  const available = Math.max(0, p.balance - held);
  return {
    held,
    available,
    rate: p.payoutRate,
    availableUsd: (available / p.payoutRate).toFixed(2),
    heldUsd: (held / p.payoutRate).toFixed(2),
  };
}
