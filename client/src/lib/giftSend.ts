/** The one place that posts a gift. Every caller goes through the send guard and passes its attempt id. */
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** Shorter than the guard's own SEND_TIMEOUT, so a dead line settles before the guard gives up on it. */
export const GIFT_TIMEOUT_MS = 12_000;

export interface GiftReply {
  /**
   * `failed` only when the server answered with a refusal. No answer, a server error or a proxy error can all
   * hide a gift that went through, so those are `unknown` and the next try must reuse the same attempt id.
   */
  result: 'sent' | 'failed' | 'unknown';
  status: number;
  data: any;
}

export async function postGift(
  body: { giftType: string; quantity?: number; attemptId: string; [key: string]: unknown },
  token: string,
  timeoutMs = GIFT_TIMEOUT_MS,
): Promise<GiftReply> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_URL}/api/threads/gift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    const data = await res.json().catch(() => null);
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
    return { result: res.ok ? 'sent' : refused ? 'failed' : 'unknown', status: res.status, data };
  } catch {
    return { result: 'unknown', status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}
