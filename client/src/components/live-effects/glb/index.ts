/**
 * GLB gift stage — public surface.
 *
 * Import the STORE statically (no three.js) and the STAGE lazily:
 *   const GlbGiftStage = lazy(() => import('@/components/live-effects/glb/GlbGiftStage'));
 */
export {
  useStageStore,
  playGiftLocally,
  playEntranceLocally,
  playMoneyMomentLocally,
  selectStageActive,
  selectEffectiveCapability,
  selectReduced,
} from './stageStore';
export type { GiftPayload, EntrancePayload, GiftPlay, EntrancePlay, Entrance2D, Callout, Pin, PinAnchor, MoneyMomentKind } from './stageStore';
export { preloadGiftManifest, preloadGiftModel, warmAllGiftModels } from './preload';
export { loadManifest, thumbUrl, markThumbMissing, onManifestChange, getAssetSources, getManifestState } from './manifest';
export type { AssetSource } from './manifest';
export { detectCapability, prefersReducedMotion } from './capability';
