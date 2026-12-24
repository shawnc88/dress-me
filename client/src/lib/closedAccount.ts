/**
 * Be With Me is 18 and over, so a birth date under 18 closes the account. The
 * server refuses every request from then on; this signs the person out here and
 * takes them to the page that says why (see pages/closed).
 */
export const ACCOUNT_CLOSED = 'bwm:account-closed';
const PASS = 'bwm:closed-pass';

/**
 * `pass` is the sign-in that was refused. It opens nothing any more, except
 * deleting the account. Kept for this tab only. A late answer about somebody who
 * was signed in here before says nothing about the person who is now, unless
 * they have `justLoggedIn` to the closed account.
 */
export function accountIsClosed(pass: string | null, justLoggedIn = false) {
  const now = localStorage.getItem('token');
  if (!justLoggedIn && now && now !== pass) return;
  try { if (pass) sessionStorage.setItem(PASS, pass); } catch {}
  window.dispatchEvent(new Event(ACCOUNT_CLOSED));
}

export function closedPass(): string | null {
  try { return sessionStorage.getItem(PASS); } catch { return null; }
}

export function forgetClosedPass() {
  try { sessionStorage.removeItem(PASS); } catch {}
}
