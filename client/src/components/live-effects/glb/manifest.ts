/**
 * Gift asset manifest — the contract with the asset lane.
 *
 *   public/gifts/models/<id>.glb   centered at origin, largest dim 1.0, Y-up,
 *                                  quantized (no draco/meshopt), ≤300 KB
 *   public/gifts/thumbs/<id>.png   256×256, all 8 gifts incl. fireworks
 *   public/gifts/manifest.json     { id: { model, thumb, bytes, bounds, tint } }
 *
 * Fireworks has NO model (particles only). Everything here degrades: no
 * manifest → default paths; a 404'd model → the placeholder mesh for that id,
 * remembered for the session so a missing file costs one request, not one
 * per gift. The swap to real artwork is filename-only.
 */

export interface ManifestEntry {
  model?: string | null;
  thumb?: string;
  bytes?: number;
  bounds?: { x: number; y: number; z: number };
  /** Hex tint used for glows, particles and lights around this gift. */
  tint?: string;
}

export type GiftManifest = Record<string, ManifestEntry>;

/** Gifts that are particles-only by design — never request a model for them. */
export const MODELLESS: ReadonlySet<string> = new Set(['fireworks']);

let manifest: GiftManifest | null = null;
let manifestState: 'idle' | 'loading' | 'ready' | 'missing' = 'idle';
let manifestPromise: Promise<GiftManifest | null> | null = null;
const listeners = new Set<() => void>();

/** Model ids whose file we tried and could not load (404 / parse error). */
const missingModels = new Set<string>();
/** Thumb ids whose PNG 404'd — tiles fall back to the emoji for the session. */
const missingThumbs = new Set<string>();

/**
 * What actually rendered for each gift this session. Not diagnostics for their
 * own sake: "every gift resolves its authored file" is a claim that has to be
 * checkable from outside the Canvas, and a placeholder silently standing in
 * for a shipped GLB is the exact failure that reads as cheap. The Effects Lab
 * prints this row; dev builds also log it once per gift.
 */
export type AssetSource = 'glb' | 'placeholder' | 'particles';
const resolvedSources = new Map<string, AssetSource>();

export function markAssetResolved(id: string, source: AssetSource) {
  if (resolvedSources.get(id) === source) return;
  resolvedSources.set(id, source);
  if (process.env.NODE_ENV !== 'production') {
    // eslint-disable-next-line no-console
    console.info(`[gifts] ${id} → ${source}${source === 'glb' ? ` ${modelUrl(id) ?? ''}` : ''}`);
  }
  notify();
}

export function getAssetSources(): Record<string, AssetSource> {
  return Object.fromEntries(resolvedSources);
}

function notify() {
  listeners.forEach((l) => l());
}

export function onManifestChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Fetch the manifest once per session. Resolves null when it does not exist yet. */
export function loadManifest(): Promise<GiftManifest | null> {
  if (manifestPromise) return manifestPromise;
  if (typeof window === 'undefined') return Promise.resolve(null);
  manifestState = 'loading';
  manifestPromise = fetch('/gifts/manifest.json', { cache: 'force-cache' })
    .then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      const json = (await r.json()) as GiftManifest;
      manifest = json && typeof json === 'object' ? json : null;
      manifestState = manifest ? 'ready' : 'missing';
      return manifest;
    })
    .catch(() => {
      manifest = null;
      manifestState = 'missing';
      return null;
    })
    .finally(notify);
  return manifestPromise;
}

export function getManifest(): GiftManifest | null {
  return manifest;
}

export function getManifestState() {
  return manifestState;
}

/** The URL the stage should try for this gift's model, or null when there is none. */
export function modelUrl(id: string): string | null {
  if (MODELLESS.has(id)) return null;
  if (missingModels.has(id)) return null;
  if (manifest) {
    const entry = manifest[id];
    // A manifest that exists but does not list the model is authoritative:
    // the asset lane has not shipped it yet, so do not probe.
    if (!entry || !entry.model) return null;
    return entry.model;
  }
  return `/gifts/models/${id}.glb`;
}

export function thumbUrl(id: string): string | null {
  if (missingThumbs.has(id)) return null;
  if (manifest) {
    const entry = manifest[id];
    if (!entry || !entry.thumb) return null;
    return entry.thumb;
  }
  return `/gifts/thumbs/${id}.png`;
}

export function tintFor(id: string, fallback: string): string {
  return manifest?.[id]?.tint || fallback;
}

export function markModelMissing(id: string) {
  if (!missingModels.has(id)) {
    missingModels.add(id);
    notify();
  }
}

export function markThumbMissing(id: string) {
  if (!missingThumbs.has(id)) {
    missingThumbs.add(id);
    notify();
  }
}

export function isModelMissing(id: string): boolean {
  return missingModels.has(id);
}
