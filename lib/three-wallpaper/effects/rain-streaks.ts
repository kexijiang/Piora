import type * as THREE from "three";
import type {
  CoverProjection,
  RainStreaksConfig,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const RAIN_VERTEX = /* glsl */ `
  attribute vec4 aSeed; // u0, v0, depth (0=far..1=near), speed

  uniform float uTime;
  uniform float uSpeedScale;
  uniform float uWorldWidth;
  uniform float uWorldHeight;
  uniform float uSlope;
  uniform vec2 uParallax;

  varying vec2 vUv;
  varying float vDepth;
  varying float vAlpha;
  varying float vScreenU;

  void main() {
    vUv = uv;
    vDepth = aSeed.z;

    float fall = fract(aSeed.y + uTime * aSeed.w * uSpeedScale);
    float u = fract(aSeed.x - fall * uSlope);
    float v = fall;

    float z = mix(-0.55, 0.72, aSeed.z);
    float depthScale = (10.0 - z) / 10.0;
    float cx = (u - 0.5) * uWorldWidth * depthScale + uParallax.x * (0.3 + aSeed.z * 1.15);
    float cy = (0.5 - v) * uWorldHeight * depthScale + uParallax.y * (0.2 + aSeed.z * 0.8);

    float len = mix(0.24, 0.56, aSeed.z) * (uWorldHeight / 6.8);
    float thick = mix(0.005, 0.011, aSeed.z) * (uWorldHeight / 6.8);

    // Rotate streak slightly along fall slope
    float angle = atan(uSlope * uWorldWidth, uWorldHeight);
    float c = cos(angle);
    float s = sin(angle);
    vec2 local = vec2(position.x * thick, position.y * len);
    vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    vec3 worldPos = vec3(cx + rot.x, cy + rot.y, z);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);

    float edgeFade = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.84, 1.0, v));
    vAlpha = edgeFade * mix(0.35, 0.95, aSeed.z);
    vScreenU = u;
  }
`;

const RAIN_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying float vDepth;
  varying float vAlpha;
  varying float vScreenU;

  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uSafeReadZoneX;

  void main() {
    // Tapered raindrop streak (brighter leading bottom tip, soft trailing tail)
    float across = sin(vUv.x * 3.14159265);
    float along = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.8) * smoothstep(0.0, 0.18, vUv.y);
    float leftEdge = 1.0 - smoothstep(0.08, 0.22, vScreenU);
    float rightStage = smoothstep(uSafeReadZoneX - 0.12, uSafeReadZoneX + 0.08, vScreenU);
    float corridorCalm = mix(0.32, 1.0, max(rightStage, leftEdge * 0.7));

    float alpha = across * along * vAlpha * corridorCalm * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

/**
 * Multi-depth 3D slanted window rain streaks with perceptible foreground/background
 * parallax and reading-corridor softening.
 */
export function createRainStreaksEffect(config: RainStreaksConfig): ThreeWallpaperEffectPlugin {
  let mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;

  function syncProjection(projection: CoverProjection) {
    if (!mesh) return;
    const u = mesh.material.uniforms;
    u.uWorldWidth.value = projection.worldWidth;
    u.uWorldHeight.value = projection.worldHeight;
    u.uSafeReadZoneX.value = projection.safeReadZoneX;
  }

  return {
    id: "rain-streaks",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const count = Math.max(24, Math.min(96, config.count));
      const baseGeo = new ctx.THREE.PlaneGeometry(1, 1);
      const seeds = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        const s1 = fract(Math.sin(i * 61.7 + 13.1) * 43758.5453);
        const s2 = fract(Math.sin(i * 119.3 + 29.7) * 28461.9123);
        const s3 = fract(Math.sin(i * 193.1 + 7.9) * 19384.5123);
        const s4 = fract(Math.sin(i * 251.9 + 41.3) * 31942.1827);
        seeds[i * 4] = s1;
        seeds[i * 4 + 1] = s2;
        seeds[i * 4 + 2] = s3;
        seeds[i * 4 + 3] = (0.38 + s4 * 0.42) * config.speed * (0.65 + s3 * 0.65);
      }
      baseGeo.setAttribute("aSeed", new ctx.THREE.InstancedBufferAttribute(seeds, 4));

      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: RAIN_VERTEX,
        fragmentShader: RAIN_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: config.additive ? ctx.THREE.AdditiveBlending : ctx.THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
          uSpeedScale: { value: 1 },
          uWorldWidth: { value: ctx.projection.worldWidth },
          uWorldHeight: { value: ctx.projection.worldHeight },
          uSlope: { value: config.slope },
          uParallax: { value: new ctx.THREE.Vector2(0, 0) },
          uColor: { value: new ctx.THREE.Vector3(...config.color) },
          uOpacity: { value: 0 },
          uSafeReadZoneX: { value: ctx.projection.safeReadZoneX },
        },
      });

      mesh = new ctx.THREE.InstancedMesh(baseGeo, material, count);
      const identity = new ctx.THREE.Matrix4();
      for (let i = 0; i < count; i++) mesh.setMatrixAt(i, identity);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      ctx.scene.add(mesh);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!mesh) return;
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.6);
      const u = mesh.material.uniforms;
      u.uTime.value = frame.elapsed;
      u.uSpeedScale.value = 0.85 + 0.35 * frame.mood.energy;
      u.uOpacity.value = config.opacity * (0.85 + 0.30 * frame.mood.energy) * intro;
      const pScale = frame.projection.worldWidth * 0.022 * frame.pointerActive;
      u.uParallax.value.set(-frame.pointerX * pScale, frame.pointerY * pScale * 0.6);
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

function fract(x: number): number {
  return x - Math.floor(x);
}
