import type { Reading } from './read';

/** What POST /api/helper/read answers with. Null when it has nothing to say. */
export type Understood =
  | { intent: 'schedule'; title: string; date: string | null; time: string | null; halfSaid: boolean; weekly: boolean }
  | { intent: 'golive'; title: string }
  | { intent: 'earned'; period: 'today' | 'yesterday' | 'week' | 'lastweek' | 'month' | 'lastmonth' | 'year' | null }
  | { intent: 'balance' } | { intent: 'need'; gift: string | null; dollars: number | null }
  | { intent: 'worth'; gift: string; count: number } | { intent: 'other' };

/** Its answer as if the built-in reader had given it: the same questions, the same card, the same tap. */
export function asReading(u: Understood | null | undefined): Reading {
  switch (u?.intent) {
    case 'schedule': {
      const [y, m, d] = (u.date ?? '').split('-').map(Number);
      const [h, mi] = (u.time ?? '').split(':').map(Number);
      return {
        kind: 'schedule', title: u.title,
        when: {
          rest: '', days: u.date ? [{ y, m, d }] : [], weekly: u.weekly || undefined,
          time: !u.time ? undefined : u.halfSaid || h > 12 ? { h, mi, half: '24' } : { h: h || 12, mi },
        },
      };
    }
    case 'golive': return { kind: 'golive', title: u.title };
    case 'earned': return { kind: 'earned', period: u.period && { id: u.period } };
    case 'balance': return { kind: 'balance' };
    case 'need': return { kind: 'need', gift: u.gift, dollars: u.dollars };
    case 'worth': return { kind: 'worth', tally: { [u.gift]: u.count } };
    default: return { kind: 'no', why: 'other' };
  }
}
