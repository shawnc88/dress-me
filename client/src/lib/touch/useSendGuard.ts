import { useEffect, useRef, useState } from 'react';
import { SEND_TIMEOUT } from './constants';
import type { Quote, SendResult } from './sendMachine';

export interface SendAttempt { attemptId: string; giftId: string; quantity: number; total: number }
export type OnSend = (a: SendAttempt) => Promise<SendResult>;
const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Exactly-once lock shared by the throw and the button. The lock is a plain
 * field set BEFORE onSend runs, never React state. A timeout reports
 * 'unknown' but keeps the lock until the real call settles, so a slow reply
 * can never overlap a second send. onSend must therefore always settle.
 */
export class SendGuard {
  private busy = false;
  constructor(private onChange: (busy: boolean) => void = () => {}, private timeout = SEND_TIMEOUT) {}
  get locked() { return this.busy; }
  /** False when a send is already running; nothing is called in that case. */
  run(q: Quote, onSend: OnSend, onResult: (r: SendResult) => void): boolean {
    if (this.busy) return false;
    this.busy = true;
    this.onChange(true);
    const timer = setTimeout(() => onResult('unknown'), this.timeout);
    const finish = (r: SendResult) => {
      clearTimeout(timer);
      this.busy = false;
      this.onChange(false);
      onResult(r);
    };
    let p: Promise<SendResult>;
    try {
      p = Promise.resolve(onSend({ attemptId: newId(), giftId: q.giftId, quantity: q.quantity, total: q.total }));
    } catch { p = Promise.resolve('unknown'); }
    // A thrown error does not prove the server refused, so it is never 'failed'.
    p.then(finish, () => finish('unknown'));
    return true;
  }
}

export function useSendGuard() {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ref = useRef<SendGuard>();
  if (!ref.current) ref.current = new SendGuard((b) => { if (alive.current) setBusy(b); });
  return { guard: ref.current, busy };
}
