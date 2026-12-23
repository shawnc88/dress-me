/**
 * The angle, place and light at which each model looks like its own picture in public/gifts/thumbs,
 * so swapping one for the other is not visible. Pose {0,0} on a turntable means exactly this view.
 * Found by comparing renders with each picture; if a model or picture is replaced, its row must be redone.
 */
export interface GiftPose {
  yaw: number; pitch: number; roll: number; // degrees
  scale: number; x: number; y: number; // model units
  exposure: number; env: number; key: number; fill: number;
  metal: number; paint: number; // material metalness, and how much of the painted colour shows unlit
  keyRgb: [number, number, number]; fillRgb: [number, number, number]; // colour of each light
}
export const DEFAULT_POSE: GiftPose = { yaw: 0, pitch: 15, roll: 0, scale: 1, x: 0, y: 0, exposure: 1, env: 0.6, key: 1.6, fill: 0.5, metal: 0.4, paint: 0.4, keyRgb: [1, 1, 1], fillRgb: [1, 1, 1] };
export const GIFT_POSE: Record<string, GiftPose> = {
  heart: { yaw: -37.1, pitch: 21.5, roll: 0.6, scale: 0.937, x: 0.006, y: 0.003, exposure: 0.614, env: 0.016, key: 6.438, fill: 0.955, metal: 0, paint: 0.449, keyRgb: [1, 0, 0], fillRgb: [1, 2.864, 1.938] },
  rose: { yaw: -38.7, pitch: 21.1, roll: -0.1, scale: 1.149, x: 0, y: 0.001, exposure: 0.497, env: 0.214, key: 5.522, fill: 1.688, metal: 0.101, paint: 0.039, keyRgb: [1, 0.784, 0.267], fillRgb: [1, 0.479, 0.389] },
  outfit: { yaw: 4.3, pitch: 16, roll: 0.1, scale: 0.857, x: -0.001, y: 0.002, exposure: 0.718, env: 0.089, key: 4.015, fill: 0.388, metal: 0.003, paint: 0.256, keyRgb: [1, 0.845, 0.406], fillRgb: [1, 0.233, 2.188] },
  spotlight: { yaw: -56.2, pitch: 18.5, roll: 0.2, scale: 0.786, x: 0.001, y: 0.001, exposure: 0.756, env: 0.225, key: 0.707, fill: 1.356, metal: 0.009, paint: 0.412, keyRgb: [1, 0.129, 0.062], fillRgb: [1, 0.625, 0.219] },
  crown: { yaw: -37.8, pitch: 22.1, roll: -0.1, scale: 0.886, x: -0.001, y: -0.002, exposure: 0.568, env: 0.156, key: 4.345, fill: 0.707, metal: 0.003, paint: 0.259, keyRgb: [1, 0.69, 0.326], fillRgb: [1, 0.189, 0] },
  halo: { yaw: -10, pitch: 16.3, roll: 1.5, scale: 0.981, x: 0.003, y: 0.003, exposure: 0.602, env: 0.043, key: 5.743, fill: 0.709, metal: 0.022, paint: 0.341, keyRgb: [1, 0.7, 0.688], fillRgb: [1, 0.829, 1.035] },
  diamond: { yaw: -37.9, pitch: 21.9, roll: 0.2, scale: 0.846, x: 0, y: -0.003, exposure: 0.509, env: 0.065, key: 5.311, fill: 1.893, metal: 0.003, paint: 0.109, keyRgb: [1, 0.78, 0.395], fillRgb: [1, 1, 0.926] },
};
export const poseFor = (id: string) => GIFT_POSE[id] ?? DEFAULT_POSE;
