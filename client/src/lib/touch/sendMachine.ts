import { ARM_ABOVE, ARM_MS, RELEASE_DOWN_V, THROW_MAX_QTY, THROW_MAX_TOTAL } from './constants';

/** Pure throw-to-send states. The finger's position decides; speed alone never sends. */
export interface Quote { giftId: string; label: string; quantity: number; total: number }
export type SendResult = 'sent' | 'failed' | 'unknown';
export type Phase = 'resting' | 'lifted' | 'armed' | 'sending' | SendResult;
export interface ThrowState { phase: Phase; quote: Quote | null; aboveSince: number | null }
export type ThrowEvent =
  | { type: 'lift'; quote: Quote }
  | { type: 'move'; y: number; lineY: number; t: number }
  | { type: 'release'; y: number; lineY: number; t: number; vy: number }
  | { type: 'quote'; quote: Quote | null }
  | { type: 'cancel' }
  | { type: 'buttonSend'; quote: Quote }
  | { type: 'settle'; result: SendResult }
  | { type: 'rest' };

export const RESTING: ThrowState = { phase: 'resting', quote: null, aboveSince: null };
const same = (a: Quote, b: Quote | null) => !!b && a.giftId === b.giftId && a.quantity === b.quantity && a.total === b.total;
const held = (s: ThrowState) => s.phase === 'lifted' || s.phase === 'armed';

export function throwAllowed(q: Quote, balance: number) {
  return q.total > 0 && q.total <= THROW_MAX_TOTAL && q.quantity >= 1 && q.quantity <= THROW_MAX_QTY && q.total <= balance;
}

/** `send` is true on exactly one transition: armed -> sending. */
export function reduce(s: ThrowState, e: ThrowEvent): { state: ThrowState; send: boolean } {
  const to = (state: ThrowState, send = false) => ({ state, send });
  switch (e.type) {
    case 'lift':
      return s.phase === 'sending' || held(s) ? to(s) : to({ phase: 'lifted', quote: e.quote, aboveSince: null });
    case 'move': {
      if (!held(s)) return to(s);
      const above = e.lineY - e.y;
      if (s.phase === 'armed') return to(above > 0 ? s : { ...s, phase: 'lifted', aboveSince: null });
      if (above < ARM_ABOVE) return to(s.aboveSince === null ? s : { ...s, aboveSince: null });
      const since = s.aboveSince ?? e.t;
      return to({ ...s, aboveSince: since, phase: e.t - since >= ARM_MS ? 'armed' : 'lifted' });
    }
    case 'release': {
      if (!held(s)) return to(s);
      // Only a state the person has already SEEN as armed may send.
      if (s.phase !== 'armed' || e.lineY - e.y <= 0 || e.vy > RELEASE_DOWN_V) return to(RESTING);
      return to({ ...s, phase: 'sending' }, true);
    }
    case 'quote':
      return held(s) && !same(s.quote!, e.quote) ? to(RESTING) : to(s);
    case 'cancel':
      return held(s) ? to(RESTING) : to(s);
    case 'buttonSend':
      return s.phase === 'sending' ? to(s) : to({ phase: 'sending', quote: e.quote, aboveSince: null });
    case 'settle':
      return s.phase === 'sending' || s.phase === 'unknown' ? to({ ...s, phase: e.result }) : to(s);
    case 'rest':
      return s.phase === 'sending' || held(s) ? to(s) : to(RESTING);
  }
}
