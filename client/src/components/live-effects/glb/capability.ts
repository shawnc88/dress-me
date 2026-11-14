/**
 * Device capability for the GLB stage. Decided once per session (and flipped
 * to 'lottie' for the rest of the session on a lost WebGL context).
 *
 *   glb     → real 3D reveals
 *   lottie  → the 2D Lottie path (LottieEffectsLayer) — WebGL missing,
 *             deviceMemory < 3 GB, or context lost
 */

export type StageCapability = 'glb' | 'lottie';

let cached: StageCapability | null = null;

export function detectCapability(): StageCapability {
  if (cached) return cached;
  if (typeof window === 'undefined') return 'lottie';
  let ok = false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    ok = !!gl;
    const lose = (gl as WebGLRenderingContext | null)?.getExtension?.('WEBGL_lose_context');
    lose?.loseContext();
  } catch {
    ok = false;
  }
  if (!ok) return (cached = 'lottie');
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (typeof mem === 'number' && mem < 3) return (cached = 'lottie');
  return (cached = 'glb');
}

/** Called from the stage's `webglcontextlost` handler. */
export function degradeToLottie() {
  cached = 'lottie';
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iP(hone|ad|od)/.test(ua)) return true;
  // iPadOS 13+ masquerades as Mac; touch points give it away.
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
