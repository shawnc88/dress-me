/**
 * Choreography — timing is DATA, not code scattered across scenes.
 *
 * Every rung has one table here: durations in ms, screen anchors as viewport
 * fractions (0..1 from the top-left), and the curve each phase uses. Scenes
 * read these and sample the pure functions below; nothing in a scene file
 * should contain a literal duration.
 *
 * Two speeds, never mixed (BWM-UX-OVERHAUL §4):
 *   UI           150–250 ms, ease-out            → handled by the 2D layers
 *   celebration  400–1200 ms, springs, overshoot → everything in this file
 */

import type { GiftIntensity } from '@/lib/liveEffects/catalog';

/* ───────────────────────── curves ───────────────────────── */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeInCubic = (t: number) => Math.pow(clamp01(t), 3);
export const easeInOutCubic = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
export const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp01(t)));
/** Celebration pop — overshoots to ~1.15 then settles (a real spring, not easeOutBack). */
export function springOvershoot(t: number, zeta = 0.42, omega = 14): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const e = Math.exp(-zeta * omega * t);
  return 1 - e * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
}
/** Drop-and-bounce: 0 → 1 with two decaying bounces (takeover landing). */
export function bounceIn(t: number): number {
  const x = clamp01(t);
  if (x < 0.62) return easeInCubic(x / 0.62);
  if (x < 0.84) {
    const u = (x - 0.62) / 0.22;
    return 1 - 0.14 * Math.sin(u * Math.PI);
  }
  const u = (x - 0.84) / 0.16;
  return 1 - 0.045 * Math.sin(u * Math.PI);
}
/** 0 at the edges, 1 in the middle — a hold with soft shoulders. */
export function envelope(t: number, inFrac = 0.15, outFrac = 0.25): number {
  const x = clamp01(t);
  if (x < inFrac) return easeOutCubic(x / inFrac);
  if (x > 1 - outFrac) return 1 - easeInCubic((x - (1 - outFrac)) / outFrac);
  return 1;
}
/** Phase progress for a window [start, start+len] in ms. */
export function phase(tMs: number, start: number, len: number): number {
  return clamp01((tMs - start) / len);
}

/* ───────────────────────── tables ───────────────────────── */

export interface Anchor {
  /** 0..1 from the left edge. */
  fx: number;
  /** 0..1 from the top edge. */
  fy: number;
}

export const FLOAT = {
  total: 2200,
  rise: 800,
  count: [5, 9] as const,
  from: { fx: 0.84, fy: 0.9 } as Anchor,
  riseFraction: 0.42,
  swayAmp: 0.18,
};

export const BURST = {
  total: 1800,
  /** Model pops in — scale 0 → 1.15 → 1 on a spring. */
  pop: 450,
  /** One full yaw while it hangs. */
  yaw: 1200,
  /** Sparkle ring expands and fades. */
  ring: 600,
  ringCount: 24,
  /** Soft light flash on the pop. */
  flash: 260,
  hold: 1100,
  dissolve: 350,
  at: { fx: 0.72, fy: 0.65 } as Anchor,
  scale: 1.05,
};

export const SWEEP = {
  total: 1500,
  enter: 550,
  hold: 400,
  exit: 550,
  from: { fx: -0.25, fy: 0.3 } as Anchor,
  land: { fx: 0.5, fy: 0.28 } as Anchor,
  to: { fx: 1.25, fy: 0.26 } as Anchor,
  scale: 1.15,
  /** Asset lane: the lamp reads best at yaw ≈ 330°, lit from (0.5, 0.38, 1.0), ~1.6 exposure. */
  baseYawRad: -0.52,
  lightFrom: [0.5, 0.38, 1.0] as const,
};

export const FIREWORKS = {
  total: 2400,
  bursts: [0, 350, 700] as const,
  burstLife: 1300,
  particlesPerBurst: 260,
  at: [
    { fx: 0.3, fy: 0.3 },
    { fx: 0.7, fy: 0.22 },
    { fx: 0.5, fy: 0.36 },
  ] as Anchor[],
  rainStart: 1100,
  rainEnd: 2400,
  rainCount: 220,
  /** gold → ember → magenta, by particle index then by age. */
  ramp: ['#FFD98E', '#F5C044', '#FF6A3D', '#F038FF'] as const,
};

export const TAKEOVER = {
  total: 2900,
  /** Drop from above with a bounce. */
  drop: 700,
  dropFrom: { fx: 0.5, fy: -0.2 } as Anchor,
  at: { fx: 0.5, fy: 0.45 } as Anchor,
  /** Model width as a fraction of the screen width. */
  widthFraction: 0.45,
  /** Landing beat: shockwave + light shutter + glints + confetti release. */
  land: 700,
  shockwave: 700,
  shutter: 380,
  glints: [700, 1000, 1150] as const,
  confetti: 120,
  confettiLife: 2000,
  yawPerSecond: 0.55,
  dissolve: 400,
  cameraDolly: 0.08,
  cameraTiltRad: 0.026,
  /** Pool fire: contributor avatars orbit for the landing second. */
  orbit: { start: 700, len: 1000, radius: 0.75 },
};

export const HALO = {
  ...TAKEOVER,
  /** The ring grows out of the creator's face until it frames the video. */
  grow: 900,
  hang: 1200,
  dissolve: 400,
  center: { fx: 0.5, fy: 0.38 } as Anchor,
  widthFraction: 0.96,
  /** The authored ring lies in XY (faces the camera); a small tilt keeps it reading as a halo, not a disc. */
  ringTiltRad: 0.3,
  /** Asset lane: the open ring reads best lit from (0.2, 0.28, 1.0). */
  lightFrom: [0.2, 0.28, 1.0] as const,
};

export const PIN = {
  /** Mini diamond lives in the banner for the pin's lifetime. */
  duration: 10000,
  yawPerSecond: (Math.PI * 2) / 10,
  size: 0.085,
};

export const RAIN = {
  ten: { total: 1800, stagger: 70, arc: 0.9 },
  ninetyNine: { total: 2400, stagger: 16 },
  instanceScale: { 10: 0.34, 99: 0.2 } as Record<number, number>,
  fall: 1400,
};

export const ENTRANCE = {
  total: 900,
  from: { fx: -0.15, fy: 0.3 } as Anchor,
  to: { fx: 1.15, fy: 0.26 } as Anchor,
  arc: 0.08,
  scale: 0.35,
  motes: 14,
  moteLife: 520,
};

export const STATIC = {
  total: 2000,
  fade: 600,
  at: { fx: 0.5, fy: 0.42 } as Anchor,
  scale: 1.3,
};

/** How long each rung keeps its 3D play alive (ms). */
export const RUNG_TOTAL: Record<GiftIntensity, number> = {
  float: FLOAT.total,
  burst: BURST.total,
  sweep: SWEEP.total,
  takeover: TAKEOVER.total,
  'takeover-pin': TAKEOVER.total,
};

/** Pool fire with 3+ fans hits one rung harder. */
export function boostRung(rung: GiftIntensity): GiftIntensity {
  switch (rung) {
    case 'float':
      return 'burst';
    case 'burst':
      return 'sweep';
    case 'sweep':
      return 'takeover';
    case 'takeover':
      return 'takeover-pin';
    default:
      return rung;
  }
}

export const isTakeover = (rung: GiftIntensity) => rung === 'takeover' || rung === 'takeover-pin';
