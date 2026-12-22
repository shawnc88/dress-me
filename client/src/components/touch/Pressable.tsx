import { useRef, type ButtonHTMLAttributes, type PointerEvent } from 'react';

/** A button that gives a little under the finger. Not for `.q-btn`, which already does. */
export default function Pressable({ style, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const at = useRef<{ x: number; y: number } | null>(null);
  const set = (el: HTMLElement, down: boolean) => { el.style.transition = `transform ${down ? 90 : 160}ms ease-out`; el.style.transform = down ? 'scale(.98)' : ''; };
  const off = (e: PointerEvent<HTMLButtonElement>) => { at.current = null; set(e.currentTarget, false); };
  return (
    <button type="button" {...rest} style={{ touchAction: 'manipulation', ...style }}
      onPointerDown={(e) => { at.current = { x: e.clientX, y: e.clientY }; set(e.currentTarget, true); onPointerDown?.(e); }}
      onPointerMove={(e) => { if (at.current && Math.hypot(e.clientX - at.current.x, e.clientY - at.current.y) > 10) off(e); onPointerMove?.(e); }}
      onPointerUp={(e) => { off(e); onPointerUp?.(e); }}
      onPointerCancel={(e) => { off(e); onPointerCancel?.(e); }}
      onPointerLeave={(e) => { off(e); onPointerLeave?.(e); }} />
  );
}
