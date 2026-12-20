/**
 * GOLD HOUR materials. Gold only reads as metal when something reflects in it,
 * so every physical material here expects the stage's Lightformer environment
 * (StageEnvironment) — never flat-shaded, never a bare MeshStandardMaterial
 * with metalness and no envMap (that is exactly what read as "1990s").
 *
 * Gift artwork keeps its own hue: the per-gift tint comes from the manifest
 * or the catalog; gold is for Crown/Halo/Star and for all stage light.
 */
import * as THREE from 'three';

export const GOLD = '#F5C044';
export const GOLD_HOT = '#FFD98E';
export const EMBER = '#FF6A3D';
export const INK = '#07060E';

export interface GiftLook {
  /** Base colour for the placeholder mesh / tinted GLB. */
  color: string;
  /** Glow, particle, sparkle and light colour. */
  tint: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
  emissive?: string;
  emissiveIntensity?: number;
  iridescence?: number;
  transmissionLike?: boolean;
}

/** Per-gift material look — placeholders use it fully; GLBs get only env tuning. */
export const LOOKS: Record<string, GiftLook> = {
  heart:     { color: '#FF3B8E', tint: '#FF4FA3', metalness: 0.3,  roughness: 0.26, clearcoat: 1.0, emissive: '#FFFFFF', emissiveIntensity: 0.3 },
  rose:      { color: '#E2185C', tint: '#FF4FA3', metalness: 0.05, roughness: 0.48, clearcoat: 0.5, emissive: '#FFFFFF', emissiveIntensity: 0.22 },
  outfit:    { color: GOLD,      tint: '#FFD84D', metalness: 1.0,  roughness: 0.24, clearcoat: 0.5, emissive: '#FFFFFF', emissiveIntensity: 0.22 },
  spotlight: { color: '#C9CCD6', tint: '#FF7A2F', metalness: 0.9,  roughness: 0.38, clearcoat: 0.3, emissive: '#FFFFFF', emissiveIntensity: 0.3 },
  fireworks: { color: '#F038FF', tint: '#F038FF', metalness: 0.5,  roughness: 0.3,  clearcoat: 0.5 },
  crown:     { color: GOLD,      tint: '#FFB020', metalness: 1.0,  roughness: 0.26, clearcoat: 0.6, emissive: '#FFFFFF', emissiveIntensity: 0.2 },
  halo:      { color: GOLD,      tint: GOLD,      metalness: 1.0,  roughness: 0.2,  clearcoat: 0.8, emissive: '#FFFFFF', emissiveIntensity: 0.35 },
  diamond:   { color: '#DFFBFF', tint: '#22E0D6', metalness: 0.2,  roughness: 0.08, clearcoat: 1.0, emissive: '#FFFFFF', emissiveIntensity: 0.45, iridescence: 0.7, transmissionLike: true },
};

export function lookFor(id: string, fallbackTint: string): GiftLook {
  return LOOKS[id] ?? { color: fallbackTint, tint: fallbackTint, metalness: 0.8, roughness: 0.25, clearcoat: 0.6 };
}

/** The placeholder/instance material for a gift. Shared per id (cached). */
const matCache = new Map<string, THREE.MeshPhysicalMaterial>();
export function giftMaterial(id: string, look: GiftLook, tintOverride?: string): THREE.MeshPhysicalMaterial {
  const key = `${id}:${tintOverride || ''}`;
  const hit = matCache.get(key);
  if (hit) return hit;
  const m = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(tintOverride || look.color),
    metalness: look.metalness,
    roughness: look.roughness,
    clearcoat: look.clearcoat,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.6,
    emissive: new THREE.Color(look.emissive || '#000000'),
    emissiveIntensity: look.emissiveIntensity ?? 0,
  });
  if (look.iridescence) {
    m.iridescence = look.iridescence;
    m.iridescenceIOR = 1.8;
    m.iridescenceThicknessRange = [120, 480];
  }
  if (look.transmissionLike) {
    // Real transmission is too heavy for a phone over live video; a glassy
    // clearcoat + high env + slight transparency sells it at 45% screen width.
    m.transparent = true;
    m.opacity = 0.92;
    m.specularIntensity = 1.2;
    m.envMapIntensity = 2.4;
  }
  matCache.set(key, m);
  return m;
}

/**
 * Upgrade an authored GLB for the stage. The asset lane ships baseColor
 * textures with default metallic/roughness factors (1/1), so the texture
 * carries the grading and THIS supplies the physical response: the map is
 * kept, the material becomes MeshPhysicalMaterial with the gift's look
 * (gold gets real roughness + clearcoat, the diamond gets iridescence), and
 * a touch of emissive-from-map keeps the painted hues alive in a dimmed room.
 */
export function upgradeGltfMaterials(root: THREE.Object3D, look: GiftLook) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // The shipped GLBs carry POSITION + TEXCOORD_0 only, no NORMAL.
    // glTF says such a mesh is flat-shaded, and GLTFLoader honours
    // that by setting `flatShading` on the material it hands us. Rebuilding the
    // material without carrying it over makes the shader read a normal
    // attribute that does not exist: normalize(vec3(0)) is NaN, NaN renders
    // black, and the takeover bloom then smears that NaN over every lit pixel
    // on the stage (the confetti went black with the crown).
    const noNormals = !mesh.geometry?.attributes.normal;
    const upgrade = (mat: THREE.Material): THREE.Material => {
      const src = mat as THREE.MeshStandardMaterial;
      const m = new THREE.MeshPhysicalMaterial({
        map: src.map ?? null,
        color: src.color ? src.color.clone() : new THREE.Color('#ffffff'),
        metalness: look.metalness,
        roughness: look.roughness,
        clearcoat: look.clearcoat,
        clearcoatRoughness: 0.14,
        envMapIntensity: 1.0,
        emissive: new THREE.Color(look.emissive || '#ffffff'),
        emissiveMap: src.map ?? null,
        emissiveIntensity: look.emissiveIntensity ?? 0.18,
        normalMap: src.normalMap ?? null,
        transparent: src.transparent,
        opacity: src.opacity,
        side: src.side,
        flatShading: src.flatShading === true || noNormals,
      });
      if (look.iridescence) {
        m.iridescence = look.iridescence;
        m.iridescenceIOR = 1.8;
        m.iridescenceThicknessRange = [120, 480];
      }
      if (look.transmissionLike) {
        m.specularIntensity = 1.2;
        m.envMapIntensity = 1.6;
      }
      m.name = src.name;
      return m;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(upgrade) : upgrade(mesh.material);
  });
}

/** Additive sprite material (glows, sparkles, rings, beams). */
export function additiveSprite(map: THREE.Texture, color: string, opacity = 1): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    map,
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
}
