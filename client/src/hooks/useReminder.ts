import { useCallback, useEffect, useRef, useState } from 'react';
import Router from 'next/router';
import { apiFetch } from '@/utils/api';
import { forgetReturn } from '@/lib/signIn';
import { haptic } from '@/utils/native';

/**
 * "Remind me" for a booked show. The server call is a TOGGLE, so we always
 * read the current state first and only send it when it would do what the
 * person asked for.
 *
 *   const { mine, busy, error, toggle } = useReminder(show.id);
 *   <ShowPoster show={show} mine={mine} remindBusy={busy} onRemind={toggle} />
 *
 * Signed out: the wish is kept, the person signs in, and _app finishes it once
 * and brings them back (useStoredReminder).
 */

const KEY = 'bwm:reminder';
const TTL = 30 * 60_000;
const CHANGED = 'bwm:reminder-changed';

interface Rsvps { count: number; mine: boolean }

async function setReminder(showId: string, on: boolean): Promise<boolean> {
  const now = await apiFetch<Rsvps>(`/api/streams/${showId}/rsvps`);
  if (now.mine === on) return on;
  const res = await apiFetch<{ going: boolean }>(`/api/streams/${showId}/rsvp`, { method: 'POST' });
  return res.going;
}

export function useReminder(showId: string | undefined) {
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  useEffect(() => {
    setMine(false);
    setError(null);
    if (!showId) return;
    let live = true;
    const read = () => {
      if (!localStorage.getItem('token')) return;
      apiFetch<Rsvps>(`/api/streams/${showId}/rsvps`).then((r) => { if (live) setMine(!!r.mine); }).catch(() => {});
    };
    // The same show can be on screen twice (poster and strip): keep them equal.
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.showId === showId) setMine(d.mine);
    };
    read();
    window.addEventListener(CHANGED, onChanged);
    return () => { live = false; window.removeEventListener(CHANGED, onChanged); };
  }, [showId]);

  const toggle = useCallback(async () => {
    if (!showId || lock.current) return;
    if (!localStorage.getItem('token')) {
      try { sessionStorage.setItem(KEY, JSON.stringify({ showId, back: Router.asPath, at: Date.now() })); } catch {}
      forgetReturn(); // this wish carries its own way back
      Router.push('/auth/login');
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(null);
    haptic('light');
    try {
      const going = await setReminder(showId, !mine);
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: { showId, mine: going } }));
    } catch {
      setError(mine ? "The reminder wasn't removed. Try again." : "The reminder didn't save. Try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [showId, mine]);

  return { mine, busy, error, toggle };
}

/** Mounted once in _app: finishes a "Remind me" that was tapped while signed out. */
export function useStoredReminder() {
  useEffect(() => {
    const finish = async () => {
      if (Router.pathname.startsWith('/auth/')) return;
      let want: { showId: string; back: string; at: number } | null = null;
      try {
        want = JSON.parse(sessionStorage.getItem(KEY) || 'null');
        if (!want) return;
        // Left sign-in without an account, or came back much later: forget it.
        if (!localStorage.getItem('token') || Date.now() - want.at > TTL) { sessionStorage.removeItem(KEY); return; }
        sessionStorage.removeItem(KEY); // once, whatever happens next
      } catch { return; }
      try {
        const mine = await setReminder(want.showId, true);
        window.dispatchEvent(new CustomEvent(CHANGED, { detail: { showId: want.showId, mine } }));
      } catch { return; }
      // A new account goes through set-up first; everyone else goes back to the show.
      if (['/', '/dashboard', '/become-creator'].includes(Router.pathname) && Router.asPath !== want.back && want.back.startsWith('/')) {
        Router.replace(want.back);
      }
    };
    finish();
    Router.events.on('routeChangeComplete', finish);
    return () => Router.events.off('routeChangeComplete', finish);
  }, []);
}
