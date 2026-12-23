import { useCallback, useEffect, useRef } from 'react';
import Router from 'next/router';
import { EDGE_GUARD, SLOP, SLOP_MOUSE, TAP_MS } from './constants';
import { acquire, isLocked, release } from './gestureLock';
import { VelocityTracker } from './velocity';

export interface DragInfo { x: number; y: number; dx: number; dy: number; vx: number; vy: number; t: number }
export interface DragOptions {
  disabled?: boolean;
  /** Called once at the slop distance. Return false to give the touch to whatever is around this piece. */
  accept?: (dx: number, dy: number) => boolean;
  /**
   * For a piece with `touch-action: pan-y` that also takes some vertical moves. Return true while the
   * move so far must not start a page scroll. Asked only until the piece accepts; after that it never scrolls.
   */
  holdScroll?: (dx: number, dy: number) => boolean;
  /** Return false at touch down to ignore it (for example, a sheet body that is scrolled). */
  canStart?: (e: PointerEvent) => boolean;
  /** Links and buttons inside may start a drag too, for lists made of them. Fields still win. A tap still reaches them. */
  overLinks?: boolean;
  onPress?: () => void;
  onStart?: (i: DragInfo) => void;
  onMove?: (i: DragInfo) => void;
  /** A real finger lift after a drag. The only callback that may send, close or dismiss. */
  onEnd?: (i: DragInfo) => void;
  onTap?: () => void;
  /** Everything else that ends a gesture. */
  onCancel?: () => void;
}
const CONTROL = 'button,a[href],input,textarea,select,[contenteditable="true"],[role="slider"],[data-touch-ignore]';

const FIELD = 'input,textarea,select,[contenteditable="true"],[role="slider"],[data-touch-ignore]';

/** The browser may still report a click where a drag was let go. It was not a tap on whatever is there. */
function swallowClick() {
  const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', stop, true);
  setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

let tapped: Event | null = null; // one tap has one receiver, the innermost piece

/** Tell a pager around us that this finger is no longer its own. It already saw the touch start. */
function dropOutside(el: HTMLElement) {
  let e: Event;
  try { e = new TouchEvent('touchcancel', { bubbles: true }); } catch { e = new Event('touchcancel', { bubbles: true }); }
  el.dispatchEvent(e);
}

/**
 * Pieces may be nested. Each watches the finger from touch down, and the first to accept the direction
 * at 6 px takes the app-wide lock; innermost is asked first. Until then nothing is hidden from anyone.
 *
 * Attach the returned ref to the piece. Set `touch-action` on the same element. */
export function useTouchDrag(options: DragOptions) {
  const opt = useRef(options);
  opt.current = options;
  const cleanup = useRef<(() => void) | null>(null);
  const cancelRef = useRef<() => void>(() => {});

  const ref = useCallback((el: HTMLElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;
    const me = {};
    const vel = new VelocityTracker();
    let id: number | null = null, dragging = false, x0 = 0, y0 = 0, t0 = 0, slop = SLOP, claimed = false, tx = 0, ty = 0, lastX = 0, lastY = 0;

    const isMine = (target: EventTarget | null) => {
      const c = (target as Element | null)?.closest?.(opt.current.overLinks ? FIELD : CONTROL);
      return !c || c === el || !el.contains(c);
    };
    const info = (x: number, y: number, t: number): DragInfo => ({ x, y, dx: x - x0, dy: y - y0, t, ...vel.get(t) });
    const end = () => {
      const p = id;
      id = null; dragging = false;
      release(me);
      WINDOW_EVENTS.forEach(([n, f]) => window.removeEventListener(n, f, true));
      document.removeEventListener('visibilitychange', onHide);
      Router.events.off('routeChangeStart', cancel);
      if (p !== null && el.hasPointerCapture?.(p)) el.releasePointerCapture(p);
    };
    const cancel = () => { if (id === null) return; end(); opt.current.onCancel?.(); };
    cancelRef.current = cancel;
    const onHide = () => { if (document.hidden) cancel(); };
    const onKey = (e: Event) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); cancel(); } };
    const onOther = (e: Event) => { if ((e as PointerEvent).pointerId !== id) cancel(); };
    const onMove = (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== id) return;
      lastX = e.clientX; lastY = e.clientY;
      vel.add(lastX, lastY, e.timeStamp);
      const dx = lastX - x0, dy = lastY - y0;
      if (!dragging) {
        if (Math.hypot(dx, dy) < slop) return;
        if ((opt.current.accept && !opt.current.accept(dx, dy)) || !acquire(me)) { cancel(); return; }
        dragging = true;
        if (e.pointerType === 'touch') { dropOutside(el); claimed = true; }
        try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone; cancel follows */ }
        opt.current.onStart?.(info(lastX, lastY, e.timeStamp));
      }
      opt.current.onMove?.(info(lastX, lastY, e.timeStamp));
    };
    const onUp = (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId !== id) return;
      const was = dragging;
      vel.add(e.clientX, e.clientY, e.timeStamp);
      const i = info(e.clientX, e.clientY, e.timeStamp);
      end();
      if (was) { swallowClick(); opt.current.onEnd?.(i); }
      else { opt.current.onCancel?.(); if (opt.current.onTap && tapped !== ev && e.timeStamp - t0 <= TAP_MS) { tapped = ev; opt.current.onTap(); } }
    };
    const WINDOW_EVENTS: [string, (e: Event) => void][] = [
      ['pointermove', onMove], ['pointerup', onUp], ['pointerdown', onOther],
      ['pointercancel', cancel], ['blur', (e) => { if (e.target === window) cancel(); }],
      ['pagehide', cancel], ['popstate', cancel], ['keydown', onKey],
    ];
    const onDown = (e: PointerEvent) => {
      if (id !== null || opt.current.disabled || e.button !== 0 || !e.isPrimary || !isMine(e.target)) return;
      if (e.pointerType === 'touch' && e.clientX <= EDGE_GUARD) return;
      if (opt.current.canStart && !opt.current.canStart(e)) return;
      if (isLocked()) return;
      id = e.pointerId; x0 = lastX = e.clientX; y0 = lastY = e.clientY; t0 = e.timeStamp;
      slop = e.pointerType === 'mouse' ? SLOP_MOUSE : SLOP;
      vel.reset(); vel.add(x0, y0, t0);
      WINDOW_EVENTS.forEach(([n, f]) => window.addEventListener(n, f, true));
      document.addEventListener('visibilitychange', onHide);
      Router.events.on('routeChangeStart', cancel);
      opt.current.onPress?.();
    };
    // pointermove fires before its touchmove, so `claimed` is already right when the touch event arrives.
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      claimed = false; tx = e.touches[0].clientX; ty = e.touches[0].clientY;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (claimed) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); return; }
      const t = e.touches[0];
      if (id !== null && e.cancelable && opt.current.holdScroll?.(t.clientX - tx, t.clientY - ty)) e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => { if (claimed && e.isTrusted) e.stopPropagation(); };
    // Touch starts captured by the child under the finger. Moving capture to `el` makes the
    // child report a loss that bubbles here, so only a loss by `el` itself counts.
    const onLost = (e: PointerEvent) => { if (e.target === el && e.pointerId === id) cancel(); };
    const noDrag = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('lostpointercapture', onLost);
    el.addEventListener('dragstart', noDrag);
    cleanup.current = () => {
      cancel();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('lostpointercapture', onLost);
      el.removeEventListener('dragstart', noDrag);
    };
  }, []);
  useEffect(() => { if (options.disabled) cancelRef.current(); }, [options.disabled]);
  return { ref, cancel: useCallback(() => cancelRef.current(), []) };
}
