/**
 * Procedural textures for the stage — soft glows, 4-point sparkles, a soft
 * ring, and circular avatar discs. All drawn once on a 2D canvas and cached;
 * nothing is fetched. These are light sources, not surfaces, so every one is
 * used additively with depthWrite off.
 */
import * as THREE from 'three';

const cache = new Map<string, THREE.Texture>();

function canvasTexture(key: string, size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

/** Soft radial disc — the universal glow sprite. White; tint via material color. */
export function glowTexture(): THREE.Texture {
  return canvasTexture('glow', 128, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.12)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

/** 4-point star with a hot core — a specular glint, not a dot. */
export function sparkleTexture(): THREE.Texture {
  return canvasTexture('sparkle', 128, (ctx, s) => {
    const c = s / 2;
    const core = ctx.createRadialGradient(c, c, 0, c, c, s * 0.18);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, s, s);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate((i * Math.PI) / 2);
      const ray = ctx.createLinearGradient(-c, 0, c, 0);
      ray.addColorStop(0, 'rgba(255,255,255,0)');
      ray.addColorStop(0.5, 'rgba(255,255,255,0.95)');
      ray.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = ray;
      ctx.beginPath();
      ctx.moveTo(-c, 0);
      ctx.lineTo(0, -s * 0.045);
      ctx.lineTo(c, 0);
      ctx.lineTo(0, s * 0.045);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  });
}

/** Soft ring — shockwaves and the halo's inner light. */
export function ringTexture(): THREE.Texture {
  return canvasTexture('ring', 256, (ctx, s) => {
    const c = s / 2;
    const g = ctx.createRadialGradient(c, c, s * 0.3, c, c, s * 0.5);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.22)');
    g.addColorStop(0.62, 'rgba(255,255,255,1)');
    g.addColorStop(0.72, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

/** Thin vertical beam with soft edges — the light shutter that sweeps a model. */
export function beamTexture(): THREE.Texture {
  return canvasTexture('beam', 128, (ctx, s) => {
    const g = ctx.createLinearGradient(0, 0, s, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.42, 'rgba(255,255,255,0.35)');
    g.addColorStop(0.5, 'rgba(255,255,255,1)');
    g.addColorStop(0.58, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const v = ctx.createLinearGradient(0, 0, 0, s);
    v.addColorStop(0, 'rgba(0,0,0,1)');
    v.addColorStop(0.2, 'rgba(0,0,0,0)');
    v.addColorStop(0.8, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, s, s);
  });
}

/**
 * Circular avatar disc with a gold rim. Resolves to a fallback (initial on
 * a tinted disc) when the image is cross-origin without CORS or 404s.
 */
export function avatarTexture(src: string | null | undefined, name: string, tint: string): Promise<THREE.Texture> {
  const key = `avatar:${src || ''}:${name}:${tint}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const size = 128;
  const draw = (img: HTMLImageElement | null) => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (img) {
      const r = Math.max(size / img.width, size / img.height);
      const w = img.width * r;
      const h = img.height * r;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    } else {
      ctx.fillStyle = '#1B1731';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = tint;
      ctx.font = `700 ${size * 0.46}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((name || '?').charAt(0).toUpperCase(), size / 2, size / 2 + 2);
    }
    ctx.restore();
    ctx.lineWidth = 6;
    ctx.strokeStyle = tint;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
    ctx.stroke();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    cache.set(key, tex);
    return tex;
  };
  if (!src) return Promise.resolve(draw(null));
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(draw(img));
    img.onerror = () => resolve(draw(null));
    img.src = src;
  });
}
