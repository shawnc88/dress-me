import { useSyncExternalStore } from 'react';
const Q = '(prefers-reduced-motion: reduce)';
const sub = (f: () => void) => {
  const m = window.matchMedia(Q);
  m.addEventListener?.('change', f);
  return () => m.removeEventListener?.('change', f);
};
/** Follows the setting live. False on the server, so markup matches. */
export const useReducedMotionSafe = () => useSyncExternalStore(sub, () => window.matchMedia(Q).matches, () => false);
