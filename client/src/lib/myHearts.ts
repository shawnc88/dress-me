import { apiFetch } from '@/utils/api';

/**
 * The viewer's own hearts given since the app opened, by clip, photo or show.
 * Every screen starts from this, because a feed kept in memory still says what
 * was true when it was loaded.
 */
let owner: string | null = null;
let mine: Record<string, boolean> = {};
const sending = new Map<string, Promise<boolean>>();

export function myHearts(): Record<string, boolean> {
  const token = typeof window === 'undefined' ? null : localStorage.getItem('token');
  if (token !== owner) { owner = token; mine = {}; }
  return mine;
}

/**
 * Makes the server agree with `want`, and answers what it ended up with. The
 * server only knows "the other way round", so quick taps go one at a time and
 * its answer is checked: two at once, or a heart given elsewhere, would leave
 * it the wrong way round for good.
 */
export function saveHeart(kind: 'reels' | 'posts' | 'streams', id: string, want: boolean): Promise<boolean> {
  const hearts = myHearts();
  const before = hearts[id] ?? !want;
  hearts[id] = want;
  const running = sending.get(id);
  if (running) return running; // it reads the newest wish when its answer comes
  const run = (async () => {
    let saved = before;
    try {
      for (let i = 0; i < 6; i++) {
        saved = !!(await apiFetch<{ liked: boolean }>(`/api/${kind}/${id}/like`, { method: 'POST' })).liked;
        if (saved === hearts[id]) break;
      }
    } catch { /* keep the last true answer */ }
    hearts[id] = saved;
    return saved;
  })().finally(() => sending.delete(id));
  sending.set(id, run);
  return run;
}
