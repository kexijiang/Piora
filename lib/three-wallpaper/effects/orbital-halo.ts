import type * as THREE from "three";
import { artworkRadiusToWorld, artworkToWorld } from "../projection";
import type {
  CoverProjection,
  OrbitalHaloConfig,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const HALO_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HALO_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform float uEnergy;
  uniform float uOpacity;
  uniform float uStyle; // 0 = orbital rings, 1 = solar eclipse corona, 2 = moon halo
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uMoodAccent;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float angle = atan(p.y, p.x);

    float pattern = 0.0;
    if (uStyle < 0.5) {
      // Sleek dual celestial orbital rings + travelling star-arc
      float ring1 = exp(-pow((r - 0.78) / 0.022, 2.0));
      float ring2 = exp(-pow((r - 0.54) / 0.016, 2.0)) * 0.65;
      float arc = pow(0.5 + 0.5 * sin(angle - uTime * 1.15), 3.0);
      float arc2 = pow(0.5 + 0.5 * sin(angle * 2.0 + uTime * 0.8), 4.0) * 0.55;
      pattern = ring1 * (0.35 + 0.85 * arc) + ring2 * (0.35 + 0.7 * arc2);
    } else if (uStyle < 1.5) {
      // Dramatic golden eclipse corona ring + subtle flaring rays
      float coronaRing = exp(-pow((r - 0.68) / 0.032, 2.0));
      float outerMist = exp(-pow((r - 0.72) / 0.16, 2.0)) * 0.35;
      float flare = pow(0.5 + 0.5 * cos(angle * 3.0 - uTime * 0.7), 4.0) * 0.65
        + pow(0.5 + 0.5 * sin(angle * 7.0 + uTime * 0.45), 6.0) * 0.35;
      pattern = coronaRing * (0.55 + 0.7 * flare) + outerMist * (0.4 + 0.6 * flare);
    } else {
      // Soft crescent moon halo + delicate constellation ring
      float ring = exp(-pow((r - 0.74) / 0.028, 2.0));
      float crescent = smoothstep(-0.35, 0.85, cos(angle - 0.65));
      float mist = exp(-pow((r - 0.72) / 0.14, 2.0)) * 0.28;
      float shimmer = 0.65 + 0.35 * sin(angle * 2.0 - uTime * 0.9);
      pattern = (ring * (0.35 + 0.85 * crescent) + mist * crescent) * shimmer;
    }

    vec3 col = mix(uColorA, uColorB, 0.5 + 0.5 * sin(angle + uTime * 0.5));
    col = mix(col, uMoodAccent, 0.28 + 0.25 * uEnergy);
    float alpha = clamp(pattern, 0.0, 1.0) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createOrbitalHaloEffect(config: OrbitalHaloConfig): ThreeWallpaperEffectPlugin {
  let mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;
  let radiusWorld = 1.0;
  let phase = 0;

  function syncProjection(projection: CoverProjection) {
    if (!mesh) return;
    const [wx, wy, wz] = artworkToWorld(projection, config.anchor[0], config.anchor[1], 0.14);
    mesh.position.set(wx, wy, wz);
    radiusWorld = artworkRadiusToWorld(projection, config.radiusPx, 0.14);
    mesh.scale.setScalar(radiusWorld * 2);
  }

  return {
    id: "orbital-halo",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const styleIdx = config.style === "eclipse" ? 1 : config.style === "moon" ? 2 : 0;
      const geometry = new ctx.THREE.PlaneGeometry(1, 1);
      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: HALO_VERTEX,
        fragmentShader: HALO_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: ctx.THREE.DoubleSide,
        blending: ctx.THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.2 },
          uOpacity: { value: 0 },
          uStyle: { value: styleIdx },
          uColorA: { value: new ctx.THREE.Vector3(...config.colorA) },
          uColorB: { value: new ctx.THREE.Vector3(...config.colorB) },
          uMoodAccent: { value: new ctx.THREE.Vector3(...config.colorA) },
        },
      });
      mesh = new ctx.THREE.Mesh(geometry, material);
      mesh.rotation.set(config.tiltX, config.tiltY, 0);
      mesh.renderOrder = 2;
      ctx.scene.add(mesh);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!mesh) return;
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.55);
      phase += frame.delta * (0.75 + frame.mood.orbitSpeed * 0.45);
      const greetFlare = frame.mood.greetSpin > 0 ? Math.sin(frame.mood.greetSpin * Math.PI) : 0;
      const rippleFlare = frame.mood.ripple > 0 ? Math.sin(frame.mood.ripple * Math.PI) : 0;
      const boost = Math.max(greetFlare, rippleFlare * 0.7);

      const [wx, wy, wz] = artworkToWorld(frame.projection, config.anchor[0], config.anchor[1], 0.14);
      mesh.position.set(
        wx - frame.pointerX * frame.pointerActive * 0.08,
        wy + Math.sin(frame.elapsed * 1.1) * radiusWorld * 0.04,
        wz,
      );
      mesh.rotation.set(
        config.tiltX + frame.pointerY * frame.pointerActive * 0.16,
        config.tiltY + frame.pointerX * frame.pointerActive * 0.22,
        phase * 0.12,
      );
      mesh.scale.setScalar(radiusWorld * 2 * (1.0 + 0.10 * frame.mood.ringExpansion + 0.14 * boost));
      const u = mesh.material.uniforms;
      u.uTime.value = phase;
      u.uEnergy.value = frame.mood.energy;
      u.uOpacity.value = config.opacity * (0.72 + 0.48 * frame.mood.energy + 0.42 * boost) * intro;
      u.uMoodAccent.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
    },
    dispose() {
      if (mesh) {
        sceneRef?.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh = null;
      }
      sceneRef = null;
    },
  };
}
