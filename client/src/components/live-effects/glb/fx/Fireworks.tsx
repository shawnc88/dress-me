/**
 * Fireworks — the one model-less gift. GPU particles: a single ShaderMaterial
 * drives every point from (origin, velocity, birth, life); the CPU uploads
 * nothing per frame but one uniform. Trails are a "fading history": each
 * particle is drawn three times at lagged ages with falling alpha.
 *
 * Three staged bursts (0 / 350 / 700 ms) across the upper half with a
 * gold → ember → magenta ramp and gravity, then a gold shimmer rain.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FIREWORKS } from '../choreography';
import type { Anchor } from '../choreography';
import { anchorToWorld } from '../anchors';

const TRAIL_LAGS = [0, 0.04, 0.085];

const VERT = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec3 aVel;
  attribute float aBirth;
  attribute float aLife;
  attribute float aLag;
  attribute float aMix;
  attribute float aSeed;
  attribute float aKind; // 0 = burst, 1 = shimmer rain
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uSize;
  varying float vAlpha;
  varying float vMix;
  varying float vAge;
  varying float vKind;
  void main() {
    float age = uTime - aBirth - aLag;
    vAge = age / aLife;
    vMix = aMix;
    vKind = aKind;
    if (age < 0.0 || age > aLife) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vAlpha = 0.0;
      return;
    }
    float k = aKind > 0.5 ? 0.6 : 1.9;
    float drag = (1.0 - exp(-k * age)) / k;
    vec3 g = vec3(0.0, aKind > 0.5 ? -0.9 : -2.6, 0.0);
    vec3 pos = aOrigin + aVel * drag + 0.5 * g * age * age;
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float fade = 1.0 - vAge;
    float twinkle = aKind > 0.5 ? (0.55 + 0.45 * sin(uTime * 14.0 + aSeed * 40.0)) : 1.0;
    float size = uSize * (aKind > 0.5 ? 0.42 : 1.0) * (0.35 + 0.65 * sqrt(fade)) * (1.0 - aLag * 5.0) * twinkle;
    gl_PointSize = size * uPixelRatio * (260.0 / -mv.z);
    vAlpha = (aKind > 0.5 ? 0.85 : 1.0) * fade * (1.0 - aLag * 7.5);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uRamp0;
  uniform vec3 uRamp1;
  uniform vec3 uRamp2;
  uniform vec3 uRamp3;
  varying float vAlpha;
  varying float vMix;
  varying float vAge;
  varying float vKind;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float core = smoothstep(1.0, 0.0, d);
    float hot = smoothstep(0.45, 0.0, d);
    float m = clamp(vMix * 0.6 + vAge * 0.7, 0.0, 1.0);
    vec3 col = m < 0.34 ? mix(uRamp0, uRamp1, m / 0.34) : m < 0.67 ? mix(uRamp1, uRamp2, (m - 0.34) / 0.33) : mix(uRamp2, uRamp3, (m - 0.67) / 0.33);
    if (vKind > 0.5) col = mix(uRamp1, uRamp0, hot);
    col += vec3(1.0, 0.95, 0.85) * hot * 0.9;
    gl_FragColor = vec4(col, core * vAlpha);
  }
`;

interface Props {
  getT: () => number;
  /** Multiplies particle count (pool boost / combo). */
  scale?: number;
  vw: number;
  vh: number;
}

export function Fireworks({ getT, scale = 1, vw, vh }: Props) {
  const { geometry, material } = useMemo(() => {
    const perBurst = Math.round(FIREWORKS.particlesPerBurst * scale);
    const burstCount = FIREWORKS.bursts.length * perBurst;
    const rainCount = Math.round(FIREWORKS.rainCount * scale);
    const total = (burstCount + rainCount) * TRAIL_LAGS.length;
    const origin = new Float32Array(total * 3);
    const vel = new Float32Array(total * 3);
    const birth = new Float32Array(total);
    const life = new Float32Array(total);
    const lag = new Float32Array(total);
    const mix = new Float32Array(total);
    const seed = new Float32Array(total);
    const kind = new Float32Array(total);
    const pos = new Float32Array(total * 3);
    let i = 0;
    const put = (o: THREE.Vector3, v: THREE.Vector3, b: number, l: number, mx: number, kd: number) => {
      for (const lg of TRAIL_LAGS) {
        origin.set([o.x, o.y, o.z], i * 3);
        vel.set([v.x, v.y, v.z], i * 3);
        birth[i] = b;
        life[i] = l;
        lag[i] = lg;
        mix[i] = mx;
        seed[i] = Math.random();
        kind[i] = kd;
        i++;
      }
    };
    const o = new THREE.Vector3();
    const v = new THREE.Vector3();
    FIREWORKS.bursts.forEach((startMs, bi) => {
      anchorToWorld(FIREWORKS.at[bi] as Anchor, vw, vh, o);
      const speed = 1.6 + bi * 0.25;
      for (let p = 0; p < perBurst; p++) {
        // Sphere-ish shell with a hot inner core — two radii so it reads as a bloom, not a disc.
        const u = Math.random();
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const r = (u < 0.25 ? 0.45 : 0.85 + Math.random() * 0.3) * speed;
        v.set(Math.sin(phi) * Math.cos(theta) * r, Math.cos(phi) * r * 0.9 + 0.3, Math.sin(phi) * Math.sin(theta) * r * 0.35);
        put(o, v, startMs / 1000, FIREWORKS.burstLife / 1000 * (0.75 + Math.random() * 0.4), (bi + Math.random() * 0.6) / 3, 0);
      }
    });
    for (let p = 0; p < rainCount; p++) {
      o.set((Math.random() - 0.5) * vw * 1.05, vh * (0.1 + Math.random() * 0.35), (Math.random() - 0.5) * 0.6);
      v.set((Math.random() - 0.5) * 0.3, -0.25 - Math.random() * 0.4, 0);
      const b = (FIREWORKS.rainStart + Math.random() * (FIREWORKS.rainEnd - FIREWORKS.rainStart - 600)) / 1000;
      put(o, v, b, 0.9 + Math.random() * 0.7, 0.1, 1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aOrigin', new THREE.BufferAttribute(origin, 3));
    geometry.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geometry.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    geometry.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
    geometry.setAttribute('aLag', new THREE.BufferAttribute(lag, 1));
    geometry.setAttribute('aMix', new THREE.BufferAttribute(mix, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geometry.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 50);
    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
        uSize: { value: 0.085 * Math.min(vw, 3) },
        uRamp0: { value: new THREE.Color(FIREWORKS.ramp[0]) },
        uRamp1: { value: new THREE.Color(FIREWORKS.ramp[1]) },
        uRamp2: { value: new THREE.Color(FIREWORKS.ramp[2]) },
        uRamp3: { value: new THREE.Color(FIREWORKS.ramp[3]) },
      },
    });
    return { geometry, material };
  }, [scale, vw, vh]);

  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);

  // The material is owned by this component's memo, so drive its uniform
  // directly — no ref round-trip through the <points> instance.
  useFrame(() => {
    material.uniforms.uTime.value = getT() / 1000;
  });

  return <points geometry={geometry} material={material} frustumCulled={false} />;
}

/** Light pulses at each burst centre so the room feels the pop, not just the sparks. */
export function FireworkFlashes({ getT, vw, vh }: { getT: () => number; vw: number; vh: number }) {
  const lights = useRef<(THREE.PointLight | null)[]>([]);
  const centres = useMemo(() => FIREWORKS.at.map((a) => anchorToWorld(a, vw, vh)), [vw, vh]);
  useFrame(() => {
    const t = getT();
    FIREWORKS.bursts.forEach((start, i) => {
      const l = lights.current[i];
      if (!l) return;
      const p = (t - start) / 420;
      l.intensity = p > 0 && p < 1 ? Math.sin(p * Math.PI) * 6 : 0;
    });
  });
  return (
    <>
      {centres.map((c, i) => (
        <pointLight key={i} ref={(el) => { lights.current[i] = el; }} position={[c.x, c.y, 1.2]} color={i === 2 ? '#F038FF' : '#FFC46B'} intensity={0} distance={6} decay={2} />
      ))}
    </>
  );
}
