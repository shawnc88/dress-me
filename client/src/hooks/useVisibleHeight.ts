import { useEffect, useState } from 'react';

export interface VisibleHeight {
  /** Pixels you can see right now: shrinks when the keyboard opens. 0 until measured. */
  height: number;
  /** The tallest it has been at this width, i.e. without the keyboard. */
  full: number;
  /** How far the visible area is scrolled down inside the page (iPhone keyboard). */
  offsetTop: number;
  /** The on-screen keyboard is taking room. */
  keyboard: boolean;
}

// The phone app tells us how tall its keyboard is; its web view does not
// shrink visualViewport. Kept outside the hook so a screen that mounts while
// the keyboard is up knows it too.
let nativeKeyboard = 0;

/**
 * The part of the screen that is really visible. A browser says so through
 * visualViewport, the phone app through its keyboard events: we believe
 * whichever leaves less room, never both added together.
 */
export function useVisibleHeight(): VisibleHeight {
  const [v, setV] = useState<VisibleHeight>({ height: 0, full: 0, offsetTop: 0, keyboard: false });

  useEffect(() => {
    const vv = window.visualViewport;
    let width = 0;
    let full = 0;
    const read = () => {
      const seen = Math.round(vv?.height ?? window.innerHeight);
      const offsetTop = Math.round(vv?.offsetTop ?? 0);
      if (window.innerWidth !== width) { width = window.innerWidth; full = 0; } // rotated
      const el = document.activeElement;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable);
      // Not typing: whatever we see is the full height (a browser bar, a resized window).
      full = typing || nativeKeyboard ? Math.max(full, seen, window.innerHeight) : Math.max(seen, window.innerHeight);
      const height = nativeKeyboard ? Math.min(seen, full - nativeKeyboard) : seen;
      const next = { height, full, offsetTop, keyboard: (typing || nativeKeyboard > 0) && full - height > 120 };
      setV((p) =>
        p.height === next.height && p.full === next.full && p.offsetTop === next.offsetTop && p.keyboard === next.keyboard ? p : next);
    };
    const onShow = (e: Event) => {
      const h = Number((e as Event & { keyboardHeight?: number }).keyboardHeight);
      nativeKeyboard = h > 0 ? Math.round(h) : 0;
      read();
    };
    const onHide = () => { nativeKeyboard = 0; read(); };
    read();
    vv?.addEventListener('resize', read);
    vv?.addEventListener('scroll', read);
    window.addEventListener('resize', read);
    window.addEventListener('keyboardWillShow', onShow);
    window.addEventListener('keyboardWillHide', onHide);
    return () => {
      vv?.removeEventListener('resize', read);
      vv?.removeEventListener('scroll', read);
      window.removeEventListener('resize', read);
      window.removeEventListener('keyboardWillShow', onShow);
      window.removeEventListener('keyboardWillHide', onHide);
    };
  }, []);

  return v;
}
