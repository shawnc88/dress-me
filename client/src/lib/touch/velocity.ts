import { V_MAX, VEL_STALE, VEL_WINDOW } from './constants';

const clamp = (v: number) => Math.max(-V_MAX, Math.min(V_MAX, v));

/** Pointer speed over the last 80 ms, in px/ms. */
export class VelocityTracker {
  private s: { x: number; y: number; t: number }[] = [];
  reset() { this.s = []; }
  add(x: number, y: number, t: number) {
    const last = this.s[this.s.length - 1];
    // Standing still must not refresh the clock, or a pause would never read 0.
    if (last && last.x === x && last.y === y) return;
    this.s.push({ x, y, t });
    while (this.s.length > 2 && t - this.s[0].t > VEL_WINDOW) this.s.shift();
  }
  get(now: number): { vx: number; vy: number } {
    const last = this.s[this.s.length - 1];
    if (!last || now - last.t >= VEL_STALE) return { vx: 0, vy: 0 };
    const first = this.s.find((p) => last.t - p.t <= VEL_WINDOW) ?? last;
    const dt = last.t - first.t;
    if (dt <= 0) return { vx: 0, vy: 0 };
    return { vx: clamp((last.x - first.x) / dt), vy: clamp((last.y - first.y) / dt) };
  }
}
