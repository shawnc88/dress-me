import { useEffect } from 'react';
import { useRouter } from 'next/router';

// Next stamps every page with the id of the build that rendered it.
const runningBuild = () => (window as unknown as { __NEXT_DATA__?: { buildId?: string } }).__NEXT_DATA__?.buildId || '';
// A small static page; its HTML carries the id of whatever build is live now.
const PROBE_PATH = '/terms';
const RELOADED_FOR_KEY = 'bwm:reloaded-for-build';
const CHECK_EVERY_MS = 5 * 60 * 1000;
// Never yank the page out from under a broadcast, a call, or a checkout.
const NEVER_RELOAD = ['/dashboard/go-live', '/stream/', '/suite/', '/payment', '/gift/', '/create'];

/**
 * Keeps a long-lived session on the latest deploy. The iOS app is a web view
 * that can stay alive for days, so without this people keep running whatever
 * version was current when they first opened it.
 *
 * When a newer build is live: reload on return to the foreground, or turn the
 * next page change into a full load. Both are invisible in normal use.
 */
export function useFreshBuild() {
  const router = useRouter();

  useEffect(() => {
    if (typeof window === 'undefined' || !runningBuild()) return;
    let stale = false;
    let liveBuild = '';
    let lastCheck = 0;

    const markReloaded = () => { try { sessionStorage.setItem(RELOADED_FOR_KEY, liveBuild); } catch { /* private mode */ } };
    const safeToReload = () => !NEVER_RELOAD.some((p) => window.location.pathname.startsWith(p));

    async function check() {
      if (stale || Date.now() - lastCheck < 30_000) return;
      lastCheck = Date.now();
      try {
        const r = await fetch(PROBE_PATH, { cache: 'no-store' });
        if (!r.ok) return;
        const m = (await r.text()).match(/"buildId":"([^"]+)"/);
        if (!m || m[1] === runningBuild()) return;
        // Reload at most once per new build, so a half-propagated deploy can
        // never put the app in a reload loop.
        let already = '';
        try { already = sessionStorage.getItem(RELOADED_FOR_KEY) || ''; } catch { /* private mode */ }
        if (already === m[1]) return;
        liveBuild = m[1];
        stale = true;
      } catch {
        /* offline: try again later */
      }
    }

    async function onVisible() {
      if (document.visibilityState !== 'visible') return;
      await check();
      if (stale && safeToReload()) { markReloaded(); window.location.reload(); }
    }

    function onRouteStart(url: string) {
      if (!stale) return;
      // Full load of the destination picks up the new build.
      markReloaded();
      window.location.assign(url);
    }

    document.addEventListener('visibilitychange', onVisible);
    router.events.on('routeChangeStart', onRouteStart);
    const iv = setInterval(check, CHECK_EVERY_MS);
    check();
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      router.events.off('routeChangeStart', onRouteStart);
      clearInterval(iv);
    };
  }, [router.events]);
}
