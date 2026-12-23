import { ARM_ABOVE, ARM_MS, FRAME_GAP, RELEASE_DOWN_V, SEEN_MS, START_BELOW, THROW_MAX_QTY, THROW_MAX_TOTAL } from './constants';

/**
 * Pure states of one throw, from lifting the gift to letting go. What happens to the send afterwards
 * lives in useSendGuard.ts, because it must outlive the component. The finger's position decides; speed
 * alone never sends.
 */
export interface Quote { giftId: string; label: string; quantity: number; total: number }
export type SendResult = 'sent' | 'failed' | 'unknown';
/** 'missed' = let go past the line before the armed state had been seen. Nothing was sent. */
export type Phase = 'resting' | 'lifted' | 'armed' | 'missed';
export interface ThrowState {
  phase: Phase;
  quote: Quote | null;
  /** The finger has been clearly under the line during this throw, so passing it is a real crossing. */
  below: boolean;
  /** ms past the line in unbroken frames; null = not past it. */
  above: number | null;
  /** Counts armings, so a late 'painted' from an earlier one is ignored. */
  arm: number;
  /** ms the armed state has been on screen; null = not drawn yet. */
  seen: number | null;
  last: number | null;
}
interface At { y: number; lineY: number }
export type ThrowEvent =
  | ({ type: 'lift'; quote: Quote } & At)
  /** From the pointer. It can disarm at once but never arm. */
  | ({ type: 'move' } & At)
  /** From the frame loop, the only thing that can arm. */
  | ({ type: 'frame'; t: number } & At)
  /** The armed state has been committed and painted. */
  | { type: 'painted'; arm: number }
  | ({ type: 'release'; vy: number } & At)
  | { type: 'quote'; quote: Quote | null }
  | { type: 'cancel' }
  | { type: 'rest' };

export const RESTING: ThrowState = { phase: 'resting', quote: null, below: false, above: null, arm: 0, seen: null, last: null };
export const sameQuote = (a: Quote | null, b: Quote | null) => !!a && !!b && a.giftId === b.giftId && a.quantity === b.quantity && a.total === b.total;
const held = (s: ThrowState) => s.phase === 'lifted' || s.phase === 'armed';

export function throwAllowed(q: Quote, balance: number) {
  return q.total > 0 && q.total <= THROW_MAX_TOTAL && q.quantity >= 1 && q.quantity <= THROW_MAX_QTY && q.total <= balance;
}
/** A throw may only start clearly under the line. Anywhere else the gift just turns. */
export const canLiftFrom = (y: number, lineY: number) => y - lineY >= START_BELOW;

/** `send` is true on exactly one transition: letting go of an armed gift the person has seen armed. */
export function reduce(s: ThrowState, e: ThrowEvent): { state: ThrowState; send: boolean } {
  const to = (state: ThrowState, send = false) => ({ state, send });
  const rest = { ...RESTING, arm: s.arm };
  switch (e.type) {
    case 'lift':
      return held(s) ? to(s) : to({ ...rest, phase: 'lifted', quote: e.quote, below: canLiftFrom(e.y, e.lineY) });
    case 'move': {
      if (!held(s)) return to(s);
      const up = e.lineY - e.y, below = s.below || canLiftFrom(e.y, e.lineY);
      if (s.phase === 'armed') return to(up > 0 ? s : { ...s, phase: 'lifted', above: null, seen: null, below });
      return to(up < ARM_ABOVE ? { ...s, above: null, below } : s);
    }
    case 'frame': {
      const n = reduce(s, { type: 'move', y: e.y, lineY: e.lineY }).state;
      if (!held(n)) return to(n);
      const gap = s.last === null ? 0 : e.t - s.last, smooth = gap <= FRAME_GAP, now = { ...n, last: e.t };
      if (n.phase === 'armed') {
        // Once it has been seen for long enough it stays seen; before that, a stall starts the count again.
        return to(n.seen === null || n.seen >= SEEN_MS ? now : { ...now, seen: smooth ? n.seen + gap : 0 });
      }
      if (!n.below || e.lineY - e.y < ARM_ABOVE) return to(now);
      const above = n.above === null || !smooth ? 0 : n.above + gap;
      return to(above >= ARM_MS ? { ...now, phase: 'armed', above, arm: n.arm + 1, seen: null } : { ...now, above });
    }
    case 'painted':
      return to(s.phase === 'armed' && s.arm === e.arm && s.seen === null ? { ...s, seen: 0 } : s);
    case 'release': {
      if (!held(s)) return to(s);
      const up = e.lineY - e.y;
      if (up <= 0 || e.vy > RELEASE_DOWN_V) return to(rest);
      if (s.phase === 'armed' && (s.seen ?? 0) >= SEEN_MS) return to(rest, true);
      return to(s.below && up >= ARM_ABOVE ? { ...rest, phase: 'missed' } : rest);
    }
    case 'quote':
      return held(s) && !sameQuote(s.quote, e.quote) ? to(rest) : to(s);
    case 'cancel':
      return held(s) ? to(rest) : to(s);
    case 'rest':
      return held(s) ? to(s) : to(rest);
  }
}
