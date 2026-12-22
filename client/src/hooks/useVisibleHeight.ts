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

/** The part of the screen that is really visible (visualViewport, else innerHeight). */
export function useVisibleHeight(): VisibleHeight {
  const [v, setV] = useState<VisibleHeight>({ height: 0, full: 0, offsetTop: 0, keyboard: false });

  useEffect(() => {
    const vv = window.visualViewport;
    let width = 0;
    let full = 0;
    const read = () => {
      const height = Math.round(vv?.height ?? window.innerHeight);
      const offsetTop = Math.round(vv?.offsetTop ?? 0);
      if (window.innerWidth !== width) { width = window.innerWidth; full = 0; } // rotated
      const el = document.activeElement;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable);
      // Not typing: whatever we see is the full height (a browser bar, a resized window).
      full = typing ? Math.max(full, height, window.innerHeight) : Math.max(height, window.innerHeight);
      const next = { height, full, offsetTop, keyboard: typing && full - height > 120 };
      setV((p) =>
        p.height === next.height && p.full === next.full && p.offsetTop === next.offsetTop && p.keyboard === next.keyboard ? p : next);
    };
    read();
    vv?.addEventListener('resize', read);
    vv?.addEventListener('scroll', read);
    window.addEventListener('resize', read);
    return () => {
      vv?.removeEventListener('resize', read);
      vv?.removeEventListener('scroll', read);
      window.removeEventListener('resize', read);
    };
  }, []);

  return v;
}
