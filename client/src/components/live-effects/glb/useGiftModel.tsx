/**
 * useGiftModel — the authored asset for a gift, or its placeholder.
 *
 *   <GiftAsset id="crown">{(asset) => <mesh geometry={asset.geometry} … />}</GiftAsset>
 *
 * Tries public/gifts/models/<id>.glb via drei `useGLTF` (manifest-aware); a
 * 404 or parse error lands in the error boundary, marks the id missing for
 * the session, and the render-prop re-runs with the placeholder mesh wearing
 * the same material. Scenes never know which one they got — that is what
 * makes the artwork swap filename-only.
 */
import { Component, Suspense, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import * as THREE from 'three';
import { useGLTF } from '@react-three/drei';
import { GLTFLoader } from 'three-stdlib';
import { peek } from 'suspend-react';
import { MODELLESS, markAssetResolved, markModelMissing, modelUrl, onManifestChange, tintFor } from './manifest';
import { placeholderGeometry } from './placeholders';
import { giftMaterial, lookFor, upgradeGltfMaterials, type GiftLook } from './materials';

export interface GiftAssetData {
  id: string;
  source: 'glb' | 'placeholder';
  /** Full-fidelity object for hero shots (normalized: centered, largest dim 1.0). */
  object: THREE.Object3D;
  /** One geometry + material for instancing (rain, float swarms). */
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  look: GiftLook;
  /** Glow / particle / light colour for this gift. */
  tint: string;
}

interface AssetProps {
  id: string;
  /** Catalog colour — the manifest tint wins when present. */
  fallbackTint: string;
  /**
   * Recolour (entrances reuse the star in violet/amber). A tint forces the
   * bevelled placeholder: multiplying a painted gold texture by violet reads
   * as mud, and the entrance star should not be mistaken for the Star gift.
   */
  tintOverride?: string;
  children: (asset: GiftAssetData) => ReactNode;
}

export function preloadModelUrl(_id: string, url: string) {
  try {
    useGLTF.preload(url, false, false);
  } catch {
    /* a failed preload surfaces at play time, where the boundary handles it */
  }
}

/**
 * Has `url` finished loading into the cache `useGLTF` reads?
 *
 * drei's preload is fire-and-forget, so there is otherwise no way to know a
 * reveal will not suspend. The Effects Lab needs that answer before it fires
 * a screenshot: a capture taken while the GLB is still parsing photographs an
 * empty stage and quietly lies about the artwork.
 *
 * `useGLTF` is `useLoader(GLTFLoader, url, …)`, and `useLoader` keys
 * suspend-react's cache on `[Proto, ...urls]` — so this peeks at the exact
 * entry, with the exact loader class drei uses.
 */
export function isModelWarm(url: string): boolean {
  try {
    return peek([GLTFLoader, url]) !== undefined;
  } catch {
    return false;
  }
}

function usePlaceholderAsset(id: string, fallbackTint: string, tintOverride?: string): GiftAssetData {
  return useMemo(() => {
    const tint = tintOverride || tintFor(id, fallbackTint);
    const look = lookFor(id, tint);
    const geometry = placeholderGeometry(id);
    const material = giftMaterial(id, look, tintOverride);
    const mesh = new THREE.Mesh(geometry, material);
    return { id, source: 'placeholder', object: mesh, geometry, material, look, tint };
  }, [id, fallbackTint, tintOverride]);
}

function PlaceholderAsset({ id, fallbackTint, tintOverride, children }: AssetProps) {
  const asset = usePlaceholderAsset(id, fallbackTint, tintOverride);
  // A recoloured entrance star is a deliberate placeholder, not a missing file.
  useEffect(() => {
    if (tintOverride) return;
    markAssetResolved(id, MODELLESS.has(id) ? 'particles' : 'placeholder');
  }, [id, tintOverride]);
  return <>{children(asset)}</>;
}

function GlbAsset({ id, url, fallbackTint, tintOverride, children }: AssetProps & { url: string }) {
  const gltf = useGLTF(url, false, false);
  const asset = useMemo<GiftAssetData>(() => {
    const tint = tintOverride || tintFor(id, fallbackTint);
    const look = lookFor(id, tint);
    const source = gltf.scene.clone(true);
    // Normalize defensively — the contract says centered/1.0, we do not rely on it.
    const box = new THREE.Box3().setFromObject(source);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const max = Math.max(size.x, size.y, size.z) || 1;
    const wrapper = new THREE.Group();
    source.position.sub(center);
    wrapper.add(source);
    wrapper.scale.setScalar(1 / max);
    upgradeGltfMaterials(source, look);
    let geometry: THREE.BufferGeometry | null = null;
    let material: THREE.Material | null = null;
    source.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!geometry && mesh.isMesh) {
        geometry = mesh.geometry;
        material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      }
    });
    return {
      id,
      source: 'glb',
      object: wrapper,
      geometry: geometry || placeholderGeometry(id),
      material: material || giftMaterial(id, look, tintOverride),
      look,
      tint,
    };
  }, [gltf, id, fallbackTint, tintOverride]);
  useEffect(() => markAssetResolved(id, 'glb'), [id]);
  return <>{children(asset)}</>;
}

interface BoundaryProps {
  id: string;
  fallback: ReactNode;
  children: ReactNode;
}

class ModelBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    markModelMissing(this.props.id);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const subscribeManifest = (fn: () => void) => onManifestChange(fn);

/** Render-prop asset provider: GLB when it exists, placeholder otherwise. */
export function GiftAsset(props: AssetProps) {
  // Re-resolve when the manifest lands or an id is marked missing mid-session:
  // a scene that mounted while the fetch was in flight must not keep a stale
  // answer for the rest of the play.
  const url = useSyncExternalStore(
    subscribeManifest,
    () => (props.tintOverride ? null : modelUrl(props.id)),
    () => null
  );
  if (!url) return <PlaceholderAsset {...props} />;
  return (
    <ModelBoundary id={props.id} fallback={<PlaceholderAsset {...props} />}>
      <Suspense fallback={null}>
        <GlbAsset {...props} url={url} />
      </Suspense>
    </ModelBoundary>
  );
}
