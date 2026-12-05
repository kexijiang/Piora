import type * as THREE from "three";
import type {
  CoverProjection,
  FloatingDepthParticlesConfig,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const DEPTH_PARTICLE_VERTEX = /* glsl */ `
  attribute vec4 aSeed;   // u0, v0, depth (0=mid..1=foreground), phase
  attribute vec3 aMotion; // speed, sizeWorld, spinSpeed

  uniform float uTime;
  uniform float uDirection; // 1=up (bubbles/embers), -1=down (petals), 0=drift
  uniform float uWorldWidth;
  uniform float uWorldHeight;
  uniform float uSafeReadZoneX;
  uniform vec2 uParallax;
  uniform float uEnergy;

  varying vec2 vUv;
  varying float vDepth;
  varying float vAlpha;
  varying float vTint;

  void main() {
    vUv = uv;
    vDepth = aSeed.z;
    vTint = fract(aSeed.w * 0.37);

    float t = uTime * aMotion.x * (0.82 + 0.42 * uEnergy);
    float u = aSeed.x;
    float v = aSeed.y;

    if (uDirection > 0.5) {
      v = fract(v - t * 0.055);
      u = fract(u + sin(t * 1.1 + aSeed.w) * 0.028);
    } else if (uDirection < -0.5) {
      v = fract(v + t * 0.048);
      u = fract(u + sin(t * 0.9 + aSeed.w) * 0.042 + t * 0.015);
    } else {
      u = fract(u + sin(t * 0.55 + aSeed.w) * 0.036);
      v = fract(v + cos(t * 0.48 + aSeed.w * 1.3) * 0.028);
    }

    // True foreground/midground depth separation (foreground z up to +1.05 shifts strongly on parallax)
    float z = mix(-0.22, 1.05, aSeed.z);
    float depthScale = (10.0 - z) / 10.0;
    float cx = (u - 0.5) * uWorldWidth * depthScale + uParallax.x * (0.35 + aSeed.z * 1.55);
    float cy = (0.5 - v) * uWorldHeight * depthScale + uParallax.y * (0.28 + aSeed.z * 1.15);

    // Real 3D tumbling orientation for petals & shards
    float rx = uTime * aMotion.z + aSeed.w;
    float ry = uTime * aMotion.z * 0.78 + aSeed.w * 1.7;
    float rz = uTime * aMotion.z * 0.45 + aSeed.w * 0.9;

    float sx = sin(rx), cxr = cos(rx);
    float sy = sin(ry), cyr = cos(ry);
    float sz = sin(rz), czr = cos(rz);

    vec3 lp = position * aMotion.y * mix(0.65, 1.55, aSeed.z);
    // Rotate Z -> Y -> X
    vec3 p1 = vec3(lp.x * czr - lp.y * sz, lp.x * sz + lp.y * czr, lp.z);
    vec3 p2 = vec3(p1.x * cyr + p1.z * sy, p1.y, -p1.x * sy + p1.z * cyr);
    vec3 p3 = vec3(p2.x, p2.y * cxr - p2.z * sx, p2.y * sx + p2.z * cxr);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(cx + p3.x, cy + p3.y, z + p3.z, 1.0);

    float edgeFade = smoothstep(0.0, 0.12, v) * (1.0 - smoothstep(0.88, 1.0, v));
    float leftEdge = 1.0 - smoothstep(0.08, 0.20, u);
    float rightStage = smoothstep(uSafeReadZoneX - 0.04, uSafeReadZoneX + 0.08, u);
    float bottomEdge = smoothstep(0.75, 0.95, v) * 0.75;
    float zoneMask = clamp(max(max(rightStage, leftEdge * 0.65), bottomEdge), 0.05, 1.0);
    vAlpha = edgeFade * zoneMask;
  }
`;

const DEPTH_PARTICLE_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying float vDepth;
  varying float vAlpha;
  varying float vTint;

  uniform float uKind; // 0 = petal, 1 = bubble, 2 = prism shard / ember
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uMoodAccent;
  uniform float uOpacity;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float mask = 0.0;
    vec3 col = mix(uColorA, uColorB, vTint);

    if (uKind < 0.5) {
      // Soft organic blossom petal silhouette with foreground bokeh softening
      vec2 q = vec2(p.x * 1.35, p.y);
      float r = length(q - vec2(0.0, 0.12 * q.x * q.x));
      float notch = smoothstep(-0.35, 0.95, p.y + 0.28 * abs(p.x));
      float soft = mix(0.18, 0.42, vDepth);
      mask = (1.0 - smoothstep(0.62 - soft, 0.95, r)) * (0.45 + 0.55 * notch);
      col = mix(col, vec3(1.0, 0.98, 0.99), smoothstep(0.4, 0.95, -p.y) * 0.35);
    } else if (uKind < 1.5) {
      // Translucent iridescent bubble with rim highlight + specular dot
      float r = length(p);
      if (r > 1.0) discard;
      float rim = pow(smoothstep(0.32, 0.92, r), 2.0) * (1.0 - smoothstep(0.88, 1.0, r));
      float spec = exp(-length(p - vec2(-0.32, 0.34)) * 5.2) * 0.85;
      float body = (1.0 - smoothstep(0.0, 0.96, r)) * 0.18;
      mask = clamp(rim * 0.95 + spec + body, 0.0, 1.0);
      col = mix(col, vec3(1.0), spec * 0.75 + rim * 0.35);
    } else {
      // Faceted prism shard / glowing ember diamond with bokeh edge on foreground
      float diamond = abs(p.x) * 1.45 + abs(p.y);
      float soft = mix(0.14, 0.44, vDepth);
      float core = 1.0 - smoothstep(0.55 - soft, 0.98, diamond);
      float ridge = exp(-abs(p.x) * 8.0) * core * 0.55;
      mask = clamp(core * 0.85 + ridge, 0.0, 1.0);
      col = mix(col, uMoodAccent, 0.35);
      col = mix(col, vec3(1.0), ridge * 0.7);
    }

    float alpha = mask * vAlpha * uOpacity;
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Real 3D tumbling foreground/midground depth elements (blossom petals, rising
 * iridescent bubbles, or foreground prism shards/embers) for unmistakable spatial
 * depth separation and character-specific visual personality.
 */
export function createFloatingDepthParticlesEffect(
  config: FloatingDepthParticlesConfig,
): ThreeWallpaperEffectPlugin {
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
    id: `floating-${config.kind}s`,
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const count = Math.max(10, Math.min(48, config.count));
      const baseGeo = new ctx.THREE.PlaneGeometry(1, 1);
      const seeds = new Float32Array(count * 4);
      const motions = new Float32Array(count * 3);
      const [minSz, maxSz] = config.sizeRangeWorld;

      for (let i = 0; i < count; i++) {
        const s1 = fract(Math.sin(i * 47.3 + 9.1) * 43758.5453);
        const s2 = fract(Math.sin(i * 89.7 + 19.7) * 28461.1234);
        const s3 = fract(Math.sin(i * 131.9 + 31.3) * 19384.7891);
        const s4 = fract(Math.sin(i * 197.1 + 53.9) * 31942.5123);

        // Concentrate 75% on right character stage & 25% on far-left / bottom foreground edge
        const u = i % 4 !== 0 ? 0.56 + s1 * 0.43 : s1 * 0.22;
        const v = i % 4 !== 0 ? 0.04 + s2 * 0.92 : 0.62 + s2 * 0.35;
        seeds[i * 4] = u;
        seeds[i * 4 + 1] = v;
        seeds[i * 4 + 2] = s3;
        seeds[i * 4 + 3] = s4 * Math.PI * 2;

        motions[i * 3] = (0.65 + s4 * 0.75) * config.speed;
        motions[i * 3 + 1] = minSz + s4 * (maxSz - minSz);
        motions[i * 3 + 2] = config.kind === "bubble" ? 0.15 : (0.55 + s3 * 1.15) * (i % 2 === 0 ? 1 : -1);
      }

      baseGeo.setAttribute("aSeed", new ctx.THREE.InstancedBufferAttribute(seeds, 4));
      baseGeo.setAttribute("aMotion", new ctx.THREE.InstancedBufferAttribute(motions, 3));

      const kindVal = config.kind === "bubble" ? 1 : config.kind === "shard" ? 2 : 0;
      const dirVal = config.direction === "up" ? 1 : config.direction === "down" ? -1 : 0;

      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: DEPTH_PARTICLE_VERTEX,
        fragmentShader: DEPTH_PARTICLE_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: ctx.THREE.DoubleSide,
        blending: config.additive ? ctx.THREE.AdditiveBlending : ctx.THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
          uDirection: { value: dirVal },
          uKind: { value: kindVal },
          uWorldWidth: { value: ctx.projection.worldWidth },
          uWorldHeight: { value: ctx.projection.worldHeight },
          uSafeReadZoneX: { value: ctx.projection.safeReadZoneX },
          uParallax: { value: new ctx.THREE.Vector2(0, 0) },
          uEnergy: { value: 0.2 },
          uColorA: { value: new ctx.THREE.Vector3(...config.colorA) },
          uColorB: { value: new ctx.THREE.Vector3(...config.colorB) },
          uMoodAccent: { value: new ctx.THREE.Vector3(...config.colorA) },
          uOpacity: { value: 0 },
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
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.55);
      const u = mesh.material.uniforms;
      u.uTime.value = frame.elapsed;
      u.uEnergy.value = frame.mood.energy;
      u.uOpacity.value = config.opacity * (0.82 + 0.35 * frame.mood.energy) * intro;
      u.uMoodAccent.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
      const pScale = frame.projection.worldWidth * 0.025 * frame.pointerActive;
      u.uParallax.value.set(-frame.pointerX * pScale, frame.pointerY * pScale * 0.72);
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
