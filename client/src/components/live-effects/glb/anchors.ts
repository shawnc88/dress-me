/**
 * Screen anchoring. Choreography talks in viewport fractions (0..1 from the
 * top-left); the stage converts them into world units on the z=0 plane using
 * r3f's live viewport, so a dolly or a resize moves everything coherently.
 */
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Anchor } from './choreography';

export function useViewportUnits() {
  const vw = useThree((s) => s.viewport.width);
  const vh = useThree((s) => s.viewport.height);
  return { vw, vh };
}

export function anchorToWorld(a: Anchor, vw: number, vh: number, out = new THREE.Vector3()): THREE.Vector3 {
  out.set((a.fx - 0.5) * vw, (0.5 - a.fy) * vh, 0);
  return out;
}

/** A model whose largest dimension is 1.0 → scale so it spans `fraction` of the screen width. */
export function scaleForWidth(fraction: number, vw: number): number {
  return fraction * vw;
}
