import Router from 'next/router';
import { fetchWithTimeout } from '@/utils/api';

// An invite is opened before the friend has an account, and only counts once
// they do. The code waits on this device until there is someone to claim it.

const KEY = 'pending_invite';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

let watching = false;
let claiming = false;

/** Remember an invite, and claim it on the first page they reach signed in. */
export function rememberInvite(code: string) {
  try {
    localStorage.setItem(KEY, code);
  } catch {}
  if (watching) return;
  watching = true;
  Router.events.on('routeChangeComplete', () => { void claimPendingInvite(); });
}

/** Claim the waiting invite, if signed in. True when coins were added. */
export async function claimPendingInvite(): Promise<boolean> {
  if (claiming) return false;
  claiming = true;
  try {
    const code = localStorage.getItem(KEY);
    const token = localStorage.getItem('token');
    if (!code || !token) return false;
    const res = await fetchWithTimeout(`${API_URL}/api/viral/referral/${encodeURIComponent(code)}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    // Any real answer settles it; a busy server or stale login can retry.
    if (res.ok || res.status === 400 || res.status === 404) localStorage.removeItem(KEY);
    return res.ok && !!(await res.json())?.rewarded;
  } catch {
    return false;
  } finally {
    claiming = false;
  }
}
