import { accountIsClosed } from '@/lib/closedAccount';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/**
 * fetch() with a hard timeout. A cold/asleep backend (e.g. Render free tier)
 * does NOT reject a pending request — it just hangs — which can leave a
 * loading spinner spinning forever. This aborts after `timeoutMs` so callers
 * always settle (the abort surfaces as a rejection they can catch).
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    if (res.status === 403) await noticeClosed(res.clone(), new Headers(init.headers).get('Authorization'));
    return res;
  } finally {
    clearTimeout(id);
  }
}

/** Whatever they were doing, the answer is the same: this account is closed. */
async function noticeClosed(res: Response, sentWith: string | null) {
  const data = await res.json().catch(() => null);
  if (data?.error?.code !== 'ACCOUNT_CLOSED') return;
  if (data.pass) accountIsClosed(data.pass, true); // only logging in gives one
  else accountIsClosed(sentWith?.replace('Bearer ', '') ?? null);
}

/** The sign-in header for a plain fetch, or nothing when signed out. */
export function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export class ApiError extends Error {
  /** `code` is the server's machine-readable reason, when it sent one. `closes` = saving that birth date closes the account. */
  constructor(public statusCode: number, message: string, public code?: string, public closes = false) {
    super(message);
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  // A caller that says whose request this is means it: this browser may be signed in as somebody else.
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // Route through fetchWithTimeout so a cold/hung backend can't strand any of
  // the ~12 screens gated on apiFetch (they'd otherwise spin forever).
  const res = await fetchWithTimeout(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error?.message || `Request failed: ${res.status}`,
      data?.error?.code,
      !!data?.closes
    );
  }

  return data as T;
}
