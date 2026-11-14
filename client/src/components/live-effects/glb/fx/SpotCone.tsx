/**
 * Volumetric-looking spotlight cone — a translucent additive cone mesh whose
 * alpha falls off from the lens to the floor, plus two point lights at the
 * lens so whatever is under it (the confetti, the room glow) actually lights.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

const VERT = /* glsl */ `
  varying float vY;
  varying vec3 vN;
  void main() {
    vY = uv.y;
    vN = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vY;
  varying vec3 vN;
  void main() {
    // Bright at the lens (top), fading to the floor; edges brighter than the core (fresnel-ish).
    float rim = pow(1.0 - abs(vN.z), 1.4);
    // Haze, not a solid wedge: the throw should sit under the room, so the
    // body stays faint and only the edges carry the light.
    float a = (0.05 + 0.34 * rim) * pow(vY, 1.9) * uOpacity;
    gl_FragColor = vec4(uColor, a);
  }
`;

interface Props {
  parent: React.RefObject<THREE.Group>;
  color: string;
  length: number;
  radius: number;
  intensity: React.MutableRefObject<number>;
}

export function SpotCone({ parent, color, length, radius, intensity }: Props) {
  const ref = useRef<THREE.Group>(null);
  const l1 = useRef<THREE.PointLight>(null);
  const l2 = useRef<THREE.PointLight>(null);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 1 } },
      }),
    [color]
  );
  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const g = ref.current;
    const p = parent.current;
    if (!g || !p) return;
    // Lens sits on the model's front-top; the cone hangs down and forward from it.
    tmp.set(0, 0.08, 0.45).multiplyScalar(p.scale.x).add(p.position);
    g.position.copy(tmp);
    g.visible = p.visible;
    const k = intensity.current;
    mat.uniforms.uOpacity.value = k;
    if (l1.current) l1.current.intensity = 9 * k;
    if (l2.current) l2.current.intensity = 4 * k;
    // Track the lamp's own sway rather than a wall clock, so the throw stays
    // welded to the housing and a frozen frame is reproducible.
    g.rotation.z = p.rotation.z * 1.2;
  });
  return (
    <group ref={ref}>
      {/* Cone built along -Y from the lens; tilted so it throws down-stage. */}
      <mesh position={[0, -length / 2, length * 0.22]} rotation={[0.42, 0, 0]} material={mat}>
        <coneGeometry args={[radius, length, 40, 1, true]} />
      </mesh>
      <pointLight ref={l1} color={color} intensity={0} distance={6} decay={2} position={[0, 0, 0.2]} />
      <pointLight ref={l2} color="#FFF1D6" intensity={0} distance={4} decay={2} position={[0, -0.6, 0.6]} />
    </group>
  );
}
