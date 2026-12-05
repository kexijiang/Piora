import type * as THREE from "three";
import type {
  AmbientMotesConfig,
  CoverProjection,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const MOTES_VERTEX = /* glsl */ `
  attribute vec3 aSeed;     // u0, v0, depthLayer (0..1)
  attribute vec3 aMotion;   // speed, swayFreq, sizePx

  uniform float uTime;
  uniform float uSpeedScale;
  uniform float uDirection; // 1 = up, 0 = drift, -1 = down
  uniform float uWorldWidth;
  uniform float uWorldHeight;
  uniform float uPixelRatio;
  uniform float uSafeReadZoneX;
  uniform vec2 uParallax;

  varying float vAlpha;
  varying float vTint;
  varying float vSoftness;

  void main() {
    float t = uTime * aMotion.x * uSpeedScale;
    float u = aSeed.x;
    float v = aSeed.y;

    if (uDirection > 0.5) {
      v = fract(v - t * 0.045);
      u = fract(u + sin(t * aMotion.y + aSeed.x * 12.0) * 0.018);
    } else if (uDirection < -0.5) {
      v = fract(v + t * 0.038);
      u = fract(u + sin(t * aMotion.y + aSeed.y * 10.0) * 0.022);
    } else {
      u = fract(u + sin(t * 0.45 + aSeed.y * 9.0) * 0.028);
      v = fract(v + cos(t * 0.38 + aSeed.x * 9.0) * 0.022);
    }

    float z = mix(-0.35, 0.45, aSeed.z);
    float depthScale = (10.0 - z) / 10.0;
    float wx = (u - 0.5) * uWorldWidth * depthScale + uParallax.x * (0.35 + aSeed.z * 0.85);
    float wy = (0.5 - v) * uWorldHeight * depthScale + uParallax.y * (0.28 + aSeed.z * 0.65);

    vec4 mvPos = modelViewMatrix * vec4(wx, wy, z, 1.0);
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = clamp(aMotion.z * uPixelRatio * (0.75 + 0.5 * aSeed.z), 2.5, 28.0);

    // Smooth vertical entry/exit fade
    float edgeFade = smoothstep(0.0, 0.12, v) * (1.0 - smoothstep(0.88, 1.0, v));

    // Carve out the primary chat reading corridor so text remains effortless to read.
    float leftEdge = 1.0 - smoothstep(0.08, 0.18, u);
    float rightStage = smoothstep(uSafeReadZoneX - 0.04, uSafeReadZoneX + 0.08, u);
    float bottomEdge = smoothstep(0.76, 0.94, v) * 0.65;
    float zoneMask = clamp(max(max(rightStage, leftEdge * 0.55), bottomEdge), 0.06, 1.0);

    float pulse = 0.55 + 0.45 * sin(uTime * (1.2 + aMotion.y) + aSeed.x * 19.0);
    vAlpha = edgeFade * zoneMask * pulse;
    vTint = aSeed.z;
    vSoftness = aSeed.z;
  }
`;

const MOTES_FRAGMENT = /* glsl */ `
  precision highp float;

  varying float vAlpha;
  varying float vTint;
  varying float vSoftness;

  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uMoodAccent;
  uniform float uOpacity;

  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;

    // Foreground motes are softer bokeh; mid/far motes have a subtle crisp sparkle
    float bokeh = smoothstep(0.5, 0.06, d);
    float core = exp(-d * d * mix(18.0, 7.5, vSoftness));
    float mask = mix(core, bokeh * 0.78, vSoftness * 0.55);

    vec3 col = mix(uColorA, uColorB, vTint);
    col = mix(col, uMoodAccent, 0.28);
    gl_FragColor = vec4(col, mask * vAlpha * uOpacity);
  }
`;

export function createAmbientMotesEffect(config: AmbientMotesConfig): ThreeWallpaperEffectPlugin {
  let points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;

  function syncProjection(projection: CoverProjection) {
    if (!points) return;
    const u = points.material.uniforms;
    u.uWorldWidth.value = projection.worldWidth;
    u.uWorldHeight.value = projection.worldHeight;
    u.uSafeReadZoneX.value = projection.safeReadZoneX;
    u.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, 1.5);
  }

  return {
    id: "ambient-motes",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const count = Math.max(8, Math.min(96, config.count));
      const positions = new Float32Array(count * 3);
      const seeds = new Float32Array(count * 3);
      const motions = new Float32Array(count * 3);
      const [minSize, maxSize] = config.sizeRangePx;

      for (let i = 0; i < count; i++) {
        const s1 = fract(Math.sin(i * 41.3 + 11.7) * 43758.5453);
        const s2 = fract(Math.sin(i * 93.7 + 23.1) * 28461.1234);
        const s3 = fract(Math.sin(i * 157.9 + 5.3) * 19384.7891);
        const s4 = fract(Math.sin(i * 211.1 + 71.9) * 31942.5123);

        // Bias ~72% of motes onto the character side (right half) and ~28% onto far-left/bottom edge
        const u = i % 10 < 7 ? 0.56 + s1 * 0.42 : s1 * 0.24;
        const v = i % 10 < 7 ? 0.06 + s2 * 0.88 : 0.65 + s2 * 0.32;

        seeds[i * 3] = u;
        seeds[i * 3 + 1] = v;
        seeds[i * 3 + 2] = s3;

        motions[i * 3] = (0.6 + s4 * 0.85) * config.speed;
        motions[i * 3 + 1] = 0.5 + s3 * 1.1;
        motions[i * 3 + 2] = minSize + s4 * (maxSize - minSize);
      }

      const geometry = new ctx.THREE.BufferGeometry();
      geometry.setAttribute("position", new ctx.THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("aSeed", new ctx.THREE.BufferAttribute(seeds, 3));
      geometry.setAttribute("aMotion", new ctx.THREE.BufferAttribute(motions, 3));

      const directionVal = config.direction === "up" ? 1 : config.direction === "down" ? -1 : 0;
      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: MOTES_VERTEX,
        fragmentShader: MOTES_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: config.additive ? ctx.THREE.AdditiveBlending : ctx.THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
          uSpeedScale: { value: 1 },
          uDirection: { value: directionVal },
          uWorldWidth: { value: ctx.projection.worldWidth },
          uWorldHeight: { value: ctx.projection.worldHeight },
          uPixelRatio: { value: 1 },
          uSafeReadZoneX: { value: ctx.projection.safeReadZoneX },
          uParallax: { value: new ctx.THREE.Vector2(0, 0) },
          uColorA: { value: new ctx.THREE.Vector3(...config.colorA) },
          uColorB: { value: new ctx.THREE.Vector3(...config.colorB) },
          uMoodAccent: { value: new ctx.THREE.Vector3(...config.colorA) },
          uOpacity: { value: 0 },
        },
      });

      points = new ctx.THREE.Points(geometry, material);
      points.frustumCulled = false;
      points.renderOrder = 3;
      ctx.scene.add(points);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!points) return;
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.55);
      const u = points.material.uniforms;
      u.uTime.value = frame.elapsed;
      u.uSpeedScale.value = 0.78 + 0.55 * frame.mood.energy;
      u.uOpacity.value = config.opacity * (0.82 + 0.35 * frame.mood.energy) * intro;
      u.uMoodAccent.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);

      const pScale = frame.projection.worldWidth * 0.018 * frame.pointerActive;
      u.uParallax.value.set(
        -frame.pointerX * pScale,
        frame.pointerY * pScale * 0.7,
      );
    },
    dispose() {
      if (points) {
        sceneRef?.remove(points);
        points.geometry.dispose();
        points.material.dispose();
        points = null;
      }
      sceneRef = null;
    },
  };
}

function fract(x: number): number {
  return x - Math.floor(x);
}
