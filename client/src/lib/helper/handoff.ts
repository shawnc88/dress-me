/**
 * The title said to the helper, carried to the go-live screen. In this tab
 * only and used once; never in the address, which servers and reports keep.
 */
const KEY = 'bwm.golive.title';

export function giveTitle(title: string) {
  try { if (title) sessionStorage.setItem(KEY, title); else sessionStorage.removeItem(KEY); } catch {}
}
export function takeTitle(): string {
  try {
    const t = sessionStorage.getItem(KEY) ?? '';
    sessionStorage.removeItem(KEY);
    return t.slice(0, 100);
  } catch { return ''; }
}
