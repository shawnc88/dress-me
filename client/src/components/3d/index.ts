/**
 * components/3d — what survived the Gift Spectacle rewrite.
 *
 * The procedural gift primitives (GiftExplosion, DiamondSpin, FloatingHearts,
 * AmbientFloaters, StageBackdrop, CameraDirector, GiftScene, useGiftAnimation)
 * are gone: gifts now play authored GLB models on
 * `components/live-effects/glb` (one lazily mounted canvas, choreography as
 * data, queue + caps in stageStore). Kept here: the HTML sender/combo HUD, the
 * procedural audio layer, and the couture/ accent kit (TiltCard et al.).
 */
export { GiftHud } from './GiftHud';
export { playGiftSound, playGiftSoundFor, playBronze, playSilver, playGold } from './giftSounds';
export type { SenderInfo, ComboInfo } from './GiftHud';
