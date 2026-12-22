import { useEffect } from 'react';
import Router from 'next/router';

/**
 * Someone signed out tapped something that needs an account. Remember the
 * screen, sign them in, and bring them back to it (useReturnAfterSignIn).
 */

const KEY = 'bwm:return';
const TTL = 30 * 60_000;

export function goSignIn() {
  try {
    sessionStorage.removeItem('bwm:reminder'); // the newest wish decides where they land
    sessionStorage.setItem(KEY, JSON.stringify({ back: Router.asPath, at: Date.now() }));
  } catch {}
  Router.push('/auth/login');
}

export function forgetReturn() {
  try { sessionStorage.removeItem(KEY); } catch {}
}

/** Mounted once in _app. Signing in ends on Home or the dashboard: go on to where they were. */
export function useReturnAfterSignIn() {
  useEffect(() => {
    const finish = () => {
      const at = Router.pathname;
      // A new account goes through set-up first; keep the address until then.
      if (at.startsWith('/auth/') || at === '/onboarding') return;
      let want: { back: string; at: number } | null = null;
      try { want = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch {}
      if (!want) return;
      forgetReturn();
      if (!localStorage.getItem('token') || Date.now() - want.at > TTL) return;
      if ((at === '/' || at === '/dashboard') && want.back.startsWith('/') && !want.back.startsWith('//') && want.back !== Router.asPath) Router.replace(want.back);
    };
    finish();
    Router.events.on('routeChangeComplete', finish);
    return () => Router.events.off('routeChangeComplete', finish);
  }, []);
}
