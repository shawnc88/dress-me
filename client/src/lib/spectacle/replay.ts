/** Play a gift's celebration again. It is only a picture: nothing is sent, counted or marked. */
export interface Replay { giftType: string; count: number; from?: string; line?: string; facts?: { label: string; value: string }[] }
let show: ((r: Replay) => void) | null = null;
export const onReplay = (f: (r: Replay) => void) => { show = f; return () => { if (show === f) show = null; }; };
export const openReplay = (r: Replay) => show?.(r);
/** Free taps, handed to whatever is drawing the room. */
const feeds = new Set<(n: number) => void>();
export const onTaps = (f: (n: number) => void) => { feeds.add(f); return () => { feeds.delete(f); }; };
export const tapHearts = (n = 1) => feeds.forEach((f) => f(n));
