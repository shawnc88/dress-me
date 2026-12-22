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
/** A send that left and has no answer yet. */
interface OpenAttempt {
  quote: Quote; attemptId: string; dismissed: boolean; at: number;
  /** Written down as it left. Another open tab must not take it for its own: that send is simply still running. */
  flying?: boolean;
}

const STORE = 'bwm:unconfirmed-gifts';
/** After this long the same gift again is surely meant as a new one. */
const KEEP_MS = 24 * 60 * 60 * 1000;
type Stored = OpenAttempt & { user: string; to: string };

let lastUser = '';
/**
 * Who is signed in, from the token itself, so one person never sees another's sends on a shared phone.
 * A token that is missing or broken for a moment does not make them someone else: that would lose their ids.
 */
function userId(): string {
  try {
    const body = (localStorage.getItem('token') ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    lastUser = String(JSON.parse(atob(body)).userId ?? '') || lastUser;
  } catch { /* keep the last one */ }
  return lastUser;
}
function readAll(): Stored[] {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(all) ? all.filter((o) => o?.attemptId && o.quote?.giftId && Date.now() - o.at < KEEP_MS) : [];
  } catch { return []; }
}
function writeAll(all: Stored[]) {
  try { if (all.length) localStorage.setItem(STORE, JSON.stringify(all.slice(-50))); else localStorage.removeItem(STORE); } catch { /* private mode: memory only */ }
}
/** One person's unconfirmed sends to one recipient. Every one is kept, not just the last, and all survive a reload. */
class AttemptStore {
  constructor(private user: string, private to: string) {}
  load = (): OpenAttempt[] => readAll().filter((o) => o.user === this.user && o.to === this.to);
  save = (o: OpenAttempt) => writeAll([...readAll().filter((x) => x.attemptId !== o.attemptId), { ...o, user: this.user, to: this.to }]);
  drop = (attemptId: string) => writeAll(readAll().filter((x) => x.attemptId !== attemptId));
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
  private open = new Map<string, OpenAttempt>();
  private subs = new Set<() => void>();
  constructor(private timeout = SEND_TIMEOUT, private cooldown = SEND_COOLDOWN, private store?: AttemptStore) {
    this.recall(true);
    this.set({});
  }
  /** Sends that left before a page reload, or in another tab, and were never answered. */
  private recall(flying: boolean) {
    this.store?.load().forEach((o) => { if (o.flying && !flying) return; const key = keyOf(o.quote); if (!this.open.has(key)) this.open.set(key, o); });
  }

  get = () => this.view;
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<SendView>) {
    const warning = [...this.open.values()].reverse().find((o) => !o.dismissed)?.quote ?? null;
    this.view = { ...this.view, ...p, warning };
    this.subs.forEach((f) => f());
  }

  /** The id the next send of this quote will use: the unconfirmed one if there is one, else a new one. */
  idFor(quote: Quote): string { this.recall(false); return this.open.get(keyOf(quote))?.attemptId ?? newId(); }

  /** The newest send without an answer that matches, for a caller whose next quote may differ from it. */
  unanswered(match: (q: Quote) => boolean): Quote | undefined {
    this.recall(false);
    return [...this.open.values()].reverse().find((o) => match(o.quote))?.quote;
  }

  /** False when locked; nothing is called in that case. onResult may run twice: 'unknown' at the timeout, then the late reply. */
  run(quote: Quote, onSend: OnSend, onResult: (r: SendResult) => void = () => {}, cooldown = this.cooldown): boolean {
    if (this.view.locked) return false;
    const key = keyOf(quote), attemptId = this.idFor(quote);
    // Was an earlier try of this very send left without an answer?
    const retry = this.open.has(key);
    const note = (): OpenAttempt => ({ quote, attemptId, dismissed: false, at: Date.now() });
    // Written down before it leaves, so a reload in the middle still knows about it.
    this.store?.save({ ...note(), flying: true });
    this.set({ pending: quote, locked: true, result: null });
    const doubt = () => { const o = note(); this.open.delete(key); this.open.set(key, o); this.store?.save(o); };
    const timer = setTimeout(() => { doubt(); this.set({ slow: true }); onResult('unknown'); }, this.timeout);
    const finish = (r: SendResult) => {
      clearTimeout(timer);
      // A refused retry says nothing about the first try, which may have been charged. Only 'sent' settles that:
      // the server answers a repeat of a paid id with the first result. So the id is kept until then.
      const kind = r === 'sent' || (r === 'failed' && !retry) ? r : null;
      if (kind) { this.open.delete(key); this.store?.drop(attemptId); } else doubt();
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
  /** "I have read the warning." The attempt id is kept: only an answer ends an attempt. */
  dismiss() { this.open.forEach((o) => { o.dismissed = true; this.store?.save(o); }); this.set({}); }
  /** Put away an old "Didn't send". Never touches a running send or a warning. */
  clearResult() { if (!this.view.locked && this.view.result) this.set({ result: null }); }
}

const guards = new Map<string, SendGuard>();
/** One guard per person and recipient for the life of the page. They are tiny, so none are thrown away. */
export function guardFor(recipientId: string): SendGuard {
  const user = userId(), key = `${user}|${recipientId}`;
  let g = guards.get(key);
  if (!g) guards.set(key, (g = new SendGuard(undefined, undefined, new AttemptStore(user, recipientId))));
  return g;
}
export function useSendGuard(recipientId: string) {
  const guard = guardFor(recipientId);
  return { guard, view: useSyncExternalStore(guard.subscribe, guard.get, () => IDLE) };
}
