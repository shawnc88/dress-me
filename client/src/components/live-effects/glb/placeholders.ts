/**
 * Placeholder geometry per gift — used ONLY until public/gifts/models/<id>.glb
 * exists. Each one honours the asset contract (centered at origin, largest
 * dimension 1.0, Y-up) so choreography built against a placeholder needs no
 * retuning when the real file lands. These are shaped silhouettes with
 * bevels and facets, never bare primitives, because they must survive a
 * screenshot at phone size.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const cache = new Map<string, THREE.BufferGeometry>();

/** Center + scale so the largest dimension is exactly 1.0. */
export function normalize(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const size = new THREE.Vector3();
  box.getSize(size);
  const center = new THREE.Vector3();
  box.getCenter(center);
  geo.translate(-center.x, -center.y, -center.z);
  const max = Math.max(size.x, size.y, size.z) || 1;
  geo.scale(1 / max, 1 / max, 1 / max);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    // mergeGeometries requires identical attribute sets.
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    }
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    return g;
  });
  const merged = mergeGeometries(prepared, false);
  prepared.forEach((g) => g.dispose());
  return merged || prepared[0];
}

function heartShape(s: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(0, s * 0.3);
  shape.bezierCurveTo(0, s * 0.6, -s * 0.5, s * 0.8, -s * 0.5, s * 0.5);
  shape.bezierCurveTo(-s * 0.5, s * 0.1, 0, 0, 0, -s * 0.3);
  shape.bezierCurveTo(0, 0, s * 0.5, s * 0.1, s * 0.5, s * 0.5);
  shape.bezierCurveTo(s * 0.5, s * 0.8, 0, s * 0.6, 0, s * 0.3);
  return shape;
}

function starShape(points: number, outer: number, inner: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function extrude(shape: THREE.Shape, depth: number, bevel: number): THREE.ExtrudeGeometry {
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.9,
    bevelSegments: 4,
    curveSegments: 18,
  });
}

/** Brilliant-cut silhouette: octahedron with a tall crown and a flat table. */
function diamondGeometry(): THREE.BufferGeometry {
  const geo = new THREE.OctahedronGeometry(1, 0).toNonIndexed();
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 0) pos.setY(i, y * 0.62);
    else pos.setY(i, y * 1.25);
  }
  // Add a girdle band by splitting the equator outward.
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const table = new THREE.CylinderGeometry(0.42, 0.42, 0.001, 8).toNonIndexed();
  table.translate(0, 0.62, 0);
  const crown = new THREE.CylinderGeometry(0.42, 1.0, 0.62, 8, 1, true).toNonIndexed();
  crown.translate(0, 0.31, 0);
  const pavilion = new THREE.CylinderGeometry(1.0, 0.0, 1.25, 8, 1, true).toNonIndexed();
  pavilion.translate(0, -0.625, 0);
  const girdle = new THREE.CylinderGeometry(1.0, 1.0, 0.07, 8, 1, true).toNonIndexed();
  const merged = merge([table, crown, pavilion, girdle]);
  merged.computeVertexNormals();
  geo.dispose();
  return merged;
}

function crownGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Band — a slightly flared ring with thickness.
  const band = new THREE.CylinderGeometry(0.52, 0.47, 0.26, 36, 1, true);
  parts.push(band);
  const bandInner = new THREE.CylinderGeometry(0.46, 0.41, 0.26, 36, 1, true);
  bandInner.scale(1, 1, 1);
  parts.push(bandInner);
  const lip = new THREE.TorusGeometry(0.5, 0.035, 10, 48);
  lip.rotateX(Math.PI / 2);
  lip.translate(0, 0.13, 0);
  parts.push(lip);
  const base = new THREE.TorusGeometry(0.47, 0.03, 10, 48);
  base.rotateX(Math.PI / 2);
  base.translate(0, -0.13, 0);
  parts.push(base);
  // Five points — tapered, with a sphere jewel on each tip.
  const points = 5;
  for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2;
    const x = Math.cos(a) * 0.46;
    const z = Math.sin(a) * 0.46;
    const spike = new THREE.ConeGeometry(0.11, 0.42, 6);
    spike.translate(0, 0.13 + 0.21, 0);
    spike.rotateY(-a);
    spike.translate(x, 0, z);
    parts.push(spike);
    const jewel = new THREE.IcosahedronGeometry(0.055, 1);
    jewel.translate(x, 0.13 + 0.42, z);
    parts.push(jewel);
  }
  // Center jewel on the front face of the band.
  const front = new THREE.IcosahedronGeometry(0.09, 1);
  front.scale(1, 1.3, 0.6);
  front.translate(0, 0, 0.52);
  parts.push(front);
  return merge(parts);
}

function roseGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Bud — a lathe of a rose profile (bulging cup narrowing to the top).
  const profile: THREE.Vector2[] = [];
  const pts: [number, number][] = [
    [0.0, 0.0], [0.16, 0.02], [0.27, 0.12], [0.32, 0.26], [0.3, 0.4], [0.24, 0.5], [0.17, 0.56], [0.08, 0.6], [0.0, 0.61],
  ];
  pts.forEach(([x, y]) => profile.push(new THREE.Vector2(x, y)));
  const bud = new THREE.LatheGeometry(profile, 28);
  bud.translate(0, 0.25, 0);
  parts.push(bud);
  // Petal fins — five slightly open petals around the bud for silhouette.
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const petal = new THREE.SphereGeometry(0.17, 12, 10, 0, Math.PI, 0, Math.PI * 0.6);
    petal.scale(1, 1.4, 0.55);
    petal.rotateX(-0.5);
    petal.rotateY(a);
    petal.translate(Math.cos(a) * 0.22, 0.5, Math.sin(a) * 0.22);
    parts.push(petal);
  }
  // Stem + two leaves.
  const stem = new THREE.CylinderGeometry(0.035, 0.045, 0.95, 10);
  stem.translate(0, -0.3, 0);
  parts.push(stem);
  for (let i = 0; i < 2; i++) {
    const leaf = new THREE.SphereGeometry(0.16, 12, 8);
    leaf.scale(1.6, 0.35, 0.08);
    leaf.rotateZ(i === 0 ? 0.6 : -0.7);
    leaf.translate(i === 0 ? 0.2 : -0.2, i === 0 ? -0.35 : -0.55, 0);
    parts.push(leaf);
  }
  return merge(parts);
}

function spotlightGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Housing — a truncated cone barrel with a lip, aimed down -Z... built along +Y then rotated.
  const barrel = new THREE.CylinderGeometry(0.42, 0.3, 0.7, 32, 1, false);
  parts.push(barrel);
  const lip = new THREE.TorusGeometry(0.43, 0.04, 10, 48);
  lip.rotateX(Math.PI / 2);
  lip.translate(0, 0.35, 0);
  parts.push(lip);
  const back = new THREE.SphereGeometry(0.3, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  back.translate(0, -0.35, 0);
  parts.push(back);
  // Yoke + base — the little stand that says "theatre lamp".
  const yoke = new THREE.TorusGeometry(0.46, 0.025, 8, 40, Math.PI);
  yoke.rotateZ(Math.PI);
  yoke.translate(0, -0.05, 0);
  parts.push(yoke);
  const post = new THREE.CylinderGeometry(0.03, 0.03, 0.35, 10);
  post.translate(0, -0.6, 0);
  parts.push(post);
  const foot = new THREE.CylinderGeometry(0.22, 0.26, 0.05, 24);
  foot.translate(0, -0.78, 0);
  parts.push(foot);
  const merged = merge(parts);
  // Lens faces +Z toward the camera after this tilt.
  merged.rotateX(Math.PI / 2 - 0.35);
  return merged;
}

export function placeholderGeometry(id: string): THREE.BufferGeometry {
  const hit = cache.get(id);
  if (hit) return hit;
  let geo: THREE.BufferGeometry;
  switch (id) {
    case 'heart':
      geo = extrude(heartShape(1), 0.42, 0.06);
      geo.rotateZ(Math.PI); // the bezier heart is drawn point-up
      break;
    case 'outfit':
      geo = extrude(starShape(5, 0.5, 0.22), 0.16, 0.05);
      break;
    case 'rose':
      geo = roseGeometry();
      break;
    case 'spotlight':
      geo = spotlightGeometry();
      break;
    case 'crown':
      geo = crownGeometry();
      break;
    case 'halo':
      geo = new THREE.TorusGeometry(0.46, 0.045, 24, 96);
      break;
    case 'diamond':
      geo = diamondGeometry();
      break;
    default:
      geo = new THREE.IcosahedronGeometry(0.5, 1);
  }
  normalize(geo);
  cache.set(id, geo);
  return geo;
}

/** Spotlight lens disc (local space, for the emissive lens + cone origin). */
export const SPOTLIGHT_LENS_LOCAL = new THREE.Vector3(0, 0.05, 0.42);
