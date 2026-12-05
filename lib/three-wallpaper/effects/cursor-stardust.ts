import type * as THREE from "three";
import type {
  CoverProjection,
  CursorTrailConfig,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const TRAIL_VERTEX = /* glsl */ `
  attribute float aLife;   // 0 (dead) .. 1 (fresh)
  attribute float aSize;
  attribute float aSeed;

  uniform float uPixelRatio;

  varying float vLife;
  varying float vSeed;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float scale = sin(clamp(aLife, 0.0, 1.0) * 3.14159265);
    gl_PointSize = aLife > 0.001 ? clamp(aSize * uPixelRatio * (0.55 + 0.65 * scale), 2.0, 26.0) : 0.0;
    vLife = aLife;
    vSeed = aSeed;
  }
`;

const TRAIL_FRAGMENT = /* glsl */ `
  precision highp float;

  varying float vLife;
  varying float vSeed;

  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uMoodAccent;
  uniform float uOpacity;

  void main() {
    if (vLife <= 0.004) discard;
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;

    float core = exp(-d * d * 24.0);
    float spikes = exp(-abs(p.x) * 24.0) * exp(-abs(p.y) * 4.5)
      + exp(-abs(p.y) * 24.0) * exp(-abs(p.x) * 4.5);
    float shape = clamp(core * 0.9 + spikes * 0.72, 0.0, 1.0);
    float fade = smoothstep(0.0, 0.22, vLife) * smoothstep(1.0, 0.85, vLife);

    vec3 col = mix(uColorA, uColorB, vSeed);
    col = mix(col, uMoodAccent, 0.35);
    col = mix(col, vec3(1.0), core * 0.5);
    gl_FragColor = vec4(col, shape * fade * uOpacity);
  }
`;

interface TrailParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  life: number;
  decay: number;
  size: number;
  seed: number;
}

/**
 * Interactive 3D stardust cursor trail: spawns delicate, short-lived four-point
 * prism sparkles as the user sweeps the pointer, dissolving cleanly at rest.
 */
export function createCursorStardustEffect(config: CursorTrailConfig): ThreeWallpaperEffectPlugin {
  const maxParticles = Math.max(12, Math.min(48, config.maxParticles ?? 32));
  const pool: TrailParticle[] = Array.from({ length: maxParticles }, (_, i) => ({
    x: 0,
    y: 0,
    z: 0.25,
    vx: 0,
    vy: 0,
    life: 0,
    decay: 1.2,
    size: 8,
    seed: (i * 0.6180339) % 1,
  }));

  let points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;
  let cursorIdx = 0;
  let spawnCooldown = 0;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let hasPrevPointer = false;
  let seedCounter = 1;

  function syncProjection(projection: CoverProjection) {
    if (!points) return;
    void projection;
    points.material.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, 1.5);
  }

  return {
    id: "cursor-stardust",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const positions = new Float32Array(maxParticles * 3);
      const lives = new Float32Array(maxParticles);
      const sizes = new Float32Array(maxParticles);
      const seeds = new Float32Array(maxParticles);
      for (let i = 0; i < maxParticles; i++) {
        seeds[i] = pool[i].seed;
        sizes[i] = pool[i].size;
      }

      const geometry = new ctx.THREE.BufferGeometry();
      geometry.setAttribute("position", new ctx.THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("aLife", new ctx.THREE.BufferAttribute(lives, 1));
      geometry.setAttribute("aSize", new ctx.THREE.BufferAttribute(sizes, 1));
      geometry.setAttribute("aSeed", new ctx.THREE.BufferAttribute(seeds, 1));

      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: TRAIL_VERTEX,
        fragmentShader: TRAIL_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: config.additive ? ctx.THREE.AdditiveBlending : ctx.THREE.NormalBlending,
        uniforms: {
          uPixelRatio: { value: 1 },
          uColorA: { value: new ctx.THREE.Vector3(...config.colorA) },
          uColorB: { value: new ctx.THREE.Vector3(...config.colorB) },
          uMoodAccent: { value: new ctx.THREE.Vector3(...config.colorA) },
          uOpacity: { value: config.opacity },
        },
      });

      points = new ctx.THREE.Points(geometry, material);
      points.frustumCulled = false;
      points.renderOrder = 5;
      ctx.scene.add(points);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!points) return;

      const dt = frame.delta;
      spawnCooldown = Math.max(0, spawnCooldown - dt);

      if (frame.elapsed > 0.1 && frame.pointerActive > 0.25) {
        if (hasPrevPointer) {
          const dx = frame.pointerX - lastPointerX;
          const dy = frame.pointerY - lastPointerY;
          const moveDist = Math.hypot(dx, dy);
          if (moveDist > 0.008 && spawnCooldown <= 0) {
            const count = moveDist > 0.045 ? 2 : 1;
            const z = 0.28;
            const depthScale = (frame.projection.cameraZ - z) / frame.projection.cameraZ;
            const wx = frame.pointerX * 0.5 * frame.projection.worldWidth * depthScale;
            const wy = -frame.pointerY * 0.5 * frame.projection.worldHeight * depthScale;
            for (let k = 0; k < count; k++) {
              seedCounter += 1;
              const r1 = fract(Math.sin(seedCounter * 12.9898) * 43758.5453) - 0.5;
              const r2 = fract(Math.sin(seedCounter * 78.233) * 28461.1234) - 0.5;
              const r3 = fract(Math.sin(seedCounter * 41.721) * 19384.5123);
              const p = pool[cursorIdx];
              cursorIdx = (cursorIdx + 1) % maxParticles;
              p.x = wx + r1 * 0.14;
              p.y = wy + r2 * 0.14;
              p.z = z + r2 * 0.12;
              p.vx = dx * 1.1 + r1 * 0.32;
              p.vy = -dy * 0.8 + 0.28 + r3 * 0.34;
              p.life = 1.0;
              p.decay = 1.05 + r3 * 0.55;
              p.size = 7.5 + r3 * 9.5;
              p.seed = r3;
            }
            spawnCooldown = 0.032;
          }
        }
        lastPointerX = frame.pointerX;
        lastPointerY = frame.pointerY;
        hasPrevPointer = true;
      } else {
        hasPrevPointer = false;
      }

      const posAttr = points.geometry.getAttribute("position") as THREE.BufferAttribute;
      const lifeAttr = points.geometry.getAttribute("aLife") as THREE.BufferAttribute;
      const sizeAttr = points.geometry.getAttribute("aSize") as THREE.BufferAttribute;
      const seedAttr = points.geometry.getAttribute("aSeed") as THREE.BufferAttribute;

      for (let i = 0; i < maxParticles; i++) {
        const p = pool[i];
        if (p.life > 0) {
          p.life = Math.max(0, p.life - dt * p.decay);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vx *= Math.exp(-dt * 2.4);
        }
        posAttr.setXYZ(i, p.x, p.y, p.z);
        lifeAttr.setX(i, p.life);
        sizeAttr.setX(i, p.size);
        seedAttr.setX(i, p.seed);
      }
      posAttr.needsUpdate = true;
      lifeAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      seedAttr.needsUpdate = true;

      points.material.uniforms.uMoodAccent.value.set(
        frame.mood.accentR,
        frame.mood.accentG,
        frame.mood.accentB,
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
