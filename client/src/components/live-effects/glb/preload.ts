/**
 * Preload a gift's GLB without pulling three.js into the caller's bundle.
 * GiftPanel calls this on open (manifest) and on tile select (model) so the
 * reveal is instant when the send lands.
 */
import { loadManifest, modelUrl, MODELLESS } from './manifest';

const requested = new Set<string>();

export function preloadGiftManifest() {
  void loadManifest();
}

export function preloadGiftModel(id: string) {
  if (typeof window === 'undefined' || MODELLESS.has(id) || requested.has(id)) return;
  requested.add(id);
  void loadManifest().then(() => {
    const url = modelUrl(id);
    if (!url) return;
    // Lazy: the loader module (drei/three) only downloads if a reveal is possible.
    import('./useGiftModel').then((m) => m.preloadModelUrl(id, url)).catch(() => {});
  });
}

/**
 * Warm every gift at once and resolve when the files are in the browser cache.
 *
 * The room never needs this — a fan picks one tile and `preloadGiftModel`
 * covers it. The Effects Lab does: a screenshot fired on page load must not
 * race the first GLB download, or the frame it captures is an empty stage.
 */
export async function warmAllGiftModels(ids: readonly string[], timeoutMs = 10000): Promise<void> {
  if (typeof window === 'undefined') return;
  await loadManifest();
  const urls = ids.map((id) => modelUrl(id)).filter((u): u is string => !!u);
  await Promise.all(urls.map((u) => fetch(u, { cache: 'force-cache' }).catch(() => null)));
  ids.forEach(preloadGiftModel);
  // Resolve only once every model has actually parsed, so the caller can be
  // sure the next reveal renders instead of suspending.
  const { isModelWarm } = await import('./useGiftModel');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !urls.every(isModelWarm)) {
    await new Promise((r) => setTimeout(r, 60));
  }
}
