import { useSyncExternalStore } from 'react';
import { SEND_COOLDOWN, SEND_TIMEOUT } from './constants';
import type { Quote, SendResult } from './sendMachine';

export interface SendAttempt {
  /** The same for every try of a send whose outcome is not known, so the server can answer with the first result. */
  attemptId: string;
  giftId: string; quantity: number; total: number;
}
export type OnSend = (a: SendAttempt) => Promise<SendResult>;
export interface SendView {
  /** onSend has not settled yet. */
  pending: Quote | null;
  /** Still pending after the timeout. */
  slow: boolean;
  /** Nothing may be sent: pending, or within the cooldown after a reply. */
  locked: boolean;
  result: { kind: 'sent' | 'failed'; quote: Quote } | null;
  /** The newest send we could not confirm. Stays until a definite reply or `dismiss()`. */
  warning: Quote | null;
}
const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const keyOf = (q: Quote) => `${q.giftId}:${q.quantity}:${q.total}`;
const IDLE: SendView = { pending: null, slow: false, locked: false, result: null, warning: null };

/**
 * Everything about sends to one recipient. It lives outside React, so closing and reopening the gift tray
 * finds the same lock, the same running send and the same unconfirmed attempts. Throw and button share it.
 * The lock is set BEFORE onSend runs. A timeout warns but keeps the lock until the real call settles,
 * so onSend must always settle.
 */
export class SendGuard {
  private view = IDLE;
  private open = new Map<string, { quote: Quote; attemptId: string; dismissed: boolean }>();
  private subs = new Set<() => void>();
  constructor(private timeout = SEND_TIMEOUT, private cooldown = SEND_COOLDOWN) {}

  get = () => this.view;
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<SendView>) {
    const warning = [...this.open.values()].reverse().find((o) => !o.dismissed)?.quote ?? null;
    this.view = { ...this.view, ...p, warning };
    this.subs.forEach((f) => f());
  }

  /** The id the next send of this quote will use: the unconfirmed one if there is one, else a new one. */
  idFor(quote: Quote): string { return this.open.get(keyOf(quote))?.attemptId ?? newId(); }
  /** Take up an attempt remembered from before a page reload. An id already held here wins. */
  adopt(quote: Quote, attemptId: string) {
    const key = keyOf(quote);
    if (!this.open.has(key)) this.open.set(key, { quote, attemptId, dismissed: true });
  }

  /** False when locked; nothing is called in that case. onResult may run twice: 'unknown' at the timeout, then the late reply. */
  run(quote: Quote, onSend: OnSend, onResult: (r: SendResult) => void = () => {}, cooldown = this.cooldown): boolean {
    if (this.view.locked) return false;
    const key = keyOf(quote), attemptId = this.idFor(quote);
    this.set({ pending: quote, locked: true, result: null });
    const doubt = () => { this.open.delete(key); this.open.set(key, { quote, attemptId, dismissed: false }); };
    const timer = setTimeout(() => { doubt(); this.set({ slow: true }); onResult('unknown'); }, this.timeout);
    const finish = (r: SendResult) => {
      clearTimeout(timer);
      const kind = r === 'sent' || r === 'failed' ? r : null;
      if (kind) this.open.delete(key); else doubt();
      this.set({ pending: null, slow: false, result: kind && { kind, quote } });
      setTimeout(() => this.set({ locked: false, ...(kind === 'sent' ? { result: null } : {}) }), cooldown);
      onResult(kind ?? 'unknown');
    };
    let p: Promise<SendResult>;
    try {
      p = Promise.resolve(onSend({ attemptId, giftId: quote.giftId, quantity: quote.quantity, total: quote.total }));
    } catch { p = Promise.resolve('unknown'); }
    // A thrown error does not prove the server refused, so it is never 'failed'.
    p.then(finish, () => finish('unknown'));
    return true;
  }
  /** "I have read the warning." The attempt id is kept: only a definite reply ends an attempt. */
  dismiss() { this.open.forEach((o) => { o.dismissed = true; }); this.set({}); }
  /** Put away an old "Didn't send". Never touches a running send or a warning. */
  clearResult() { if (!this.view.locked && this.view.result) this.set({ result: null }); }
}

const guards = new Map<string, SendGuard>();
/** One guard per recipient for the life of the page. They are tiny, so none are thrown away. */
export function guardFor(recipientId: string): SendGuard {
  let g = guards.get(recipientId);
  if (!g) guards.set(recipientId, (g = new SendGuard()));
  return g;
}
export function useSendGuard(recipientId: string) {
  const guard = guardFor(recipientId);
  return { guard, view: useSyncExternalStore(guard.subscribe, guard.get, guard.get) };
}
