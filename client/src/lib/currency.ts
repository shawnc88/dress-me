/**
 * The word for the app's gifting currency, in one place. Never type the word
 * on a screen: use these, so it can change in one line. The store products
 * are named with it, so it stays "threads" until those change too.
 */
export const CURRENCY = { one: 'thread', many: 'threads' } as const;

/** "1 thread", "1,000 threads" */
export function currencyAmount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? CURRENCY.one : CURRENCY.many}`;
}
