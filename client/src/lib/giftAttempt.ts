/**
 * One id per press of Send, so the server charges it once (POST /api/threads/gift, `attemptId`).
 *
 * The id is kept until the server gives a definite answer. If the answer is lost
 * (connection dropped, server error, page reloaded by the coin purchase), the next
 * try of the same gift to the same person carries the same id, and the server
 * answers with the first result instead of charging again.
 */
const PREFIX = 'bwm:gift-attempt:';
const KEEP_MS = 10 * 60_000;

interface Kept { id: string; at: number }
const memory = new Map<string, Kept>(); // for browsers that refuse storage

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function read(key: string): Kept | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    if (raw) return JSON.parse(raw) as Kept;
  } catch {}
  return memory.get(key) ?? null;
}

export const attemptKey = (to: string, giftType: string, quantity: number) => `${to}:${giftType}:${quantity}`;

/** The id this send must carry: the unanswered one if there is one, else a new one. Call before sending. */
export function attemptFor(key: string): string {
  const kept = read(key);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.id;
  const next = { id: newId(), at: Date.now() };
  memory.set(key, next);
  try { sessionStorage.setItem(PREFIX + key, JSON.stringify(next)); } catch {}
  return next.id;
}

/** Did the server really answer? A server error or a timeout can hide a gift that went through. */
export const isAnswer = (status: number) => status < 500 && status !== 408;

/** No answer came back, so the gift may have gone through. The next try carries the same attempt. */
export const UNSURE = "The connection dropped. Send the same gift again and you won't pay twice.";

/** The server answered this attempt: the next press is a new gift. */
export function settleAttempt(key: string, id: string) {
  if (read(key)?.id !== id) return;
  memory.delete(key);
  try { sessionStorage.removeItem(PREFIX + key); } catch {}
}
