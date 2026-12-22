import Router from 'next/router';
import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * One way back for the whole app.
 *
 * `window.history.length` can't answer "is there a screen of ours behind this
 * one": it counts pages from before the app was opened, and inside the phone
 * app a screen opened from a notification or a link has nothing behind it at
 * all, so a bare `router.back()` does nothing. Instead we keep our own list of
 * the screens visited this session (by the key Next stamps on each history
 * entry) and fall back to a sensible parent when the list is empty.
 */

const stack: string[] = [];

function currentKey(): string | null {
  if (typeof window === 'undefined') return null;
  const key = (window.history.state as { key?: string } | null)?.key;
  return typeof key === 'string' ? key : null;
}

function record() {
  const key = currentKey();
  if (!key) return;
  const at = stack.indexOf(key);
  // Seen before = the person moved back (or forward) to it: drop what was above.
  if (at >= 0) stack.length = at + 1;
  else stack.push(key);
}

/** True when there is a screen of this app behind the current one. */
export function canGoBack(): boolean {
  const key = currentKey();
  if (!key) return false;
  return stack.indexOf(key) > 0;
}

/** Go to the previous screen, or to `fallback` when there isn't one. */
export function goBack(fallback: string = '/') {
  if (canGoBack()) Router.back();
  else Router.replace(fallback);
}

/** Screens that are a tab of their own: nothing to go back to. */
const ROOTS = new Set(['/', '/search', '/messages', '/profile', '/studio']);

export function isRootScreen(pathname: string): boolean {
  return ROOTS.has(pathname);
}

/**
 * Where "back" lands when a screen was opened cold (a link, a notification).
 * Anything not listed goes home.
 */
export function parentOf(pathname: string): string {
  if (pathname.startsWith('/dashboard/')) return '/dashboard';
  if (pathname.startsWith('/admin/')) return '/admin';
  if (pathname.startsWith('/settings/')) return '/settings';
  if (pathname === '/settings') return '/profile';
  if (pathname === '/dashboard' || pathname === '/replays' || pathname === '/gift/plus') return '/profile';
  if (pathname === '/messages/[id]') return '/messages';
  if (pathname === '/class/[id]') return '/classes';
  if (pathname === '/replay/[id]') return '/replays';
  if (pathname === '/stream/[id]' || pathname === '/suite/[streamId]') return '/?tab=live';
  if (pathname === '/create' || pathname === '/create-reel') return '/studio';
  return '/';
}

/** Screens where a sideways drag already means something else. */
const NO_SWIPE = new Set(['/stream/[id]', '/suite/[streamId]', '/create', '/create-reel', '/onboarding', '/dashboard/go-live']);

/**
 * Mounted once in _app. Keeps the visited-screens list, and inside the phone
 * app adds the swipe-from-the-left-edge gesture people expect (a browser
 * already has its own, so it stays off there).
 */
export function useBackNavigation() {
  useEffect(() => {
    record();
    Router.events.on('routeChangeComplete', record);
    return () => Router.events.off('routeChangeComplete', record);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;

    function onStart(e: TouchEvent) {
      const t = e.touches[0];
      tracking = e.touches.length === 1 && t.clientX <= 24;
      startX = t.clientX;
      startY = t.clientY;
    }
    function onEnd(e: TouchEvent) {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (dx < 70 || dy > 60) return;
      const path = Router.pathname;
      if (isRootScreen(path) || NO_SWIPE.has(path)) return;
      goBack(parentOf(path));
    }
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchend', onEnd);
    };
  }, []);
}
