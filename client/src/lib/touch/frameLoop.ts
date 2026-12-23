import { clampDt } from './physics';

/** One requestAnimationFrame loop for every piece. It sleeps when nothing moves or the tab is hidden. */
type Tick = (dt: number, now: number) => boolean; // return false to stop
const ticks = new Set<Tick>();
let raf = 0, last = 0;

function frame(now: number) {
  const dt = last ? clampDt(now - last) : 16;
  last = now;
  ticks.forEach((t) => { if (!t(dt, now)) ticks.delete(t); });
  raf = 0;
  if (ticks.size) wake(); else last = 0;
}
function wake() {
  if (raf || typeof document === 'undefined' || document.hidden) return;
  raf = requestAnimationFrame(frame);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; last = 0; } else if (ticks.size) wake();
  });
}
export function run(t: Tick): () => void { ticks.add(t); wake(); return () => { ticks.delete(t); }; }
export const isRunning = () => ticks.size > 0;
