import type * as THREE from "three";
import { artworkRadiusToWorld, artworkToWorld } from "../projection";
import type {
  CoverProjection,
  StarfieldConfig,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const STARFIELD_VERTEX = /* glsl */ `
  attribute float aPhase;
  attribute float aFreq;
  attribute float aSize;
  attribute float aLayer;
  attribute float aTint;

  uniform float uTime;
  uniform float uPixelRatio;
  uniform vec2 uParallax;

  varying float vAlpha;
  varying float vTint;

  void main() {
    vec3 pos = position;
    pos.x += uParallax.x * (0.28 + aLayer * 0.85);
    pos.y += uParallax.y * (0.22 + aLayer * 0.68);

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float twinkle = 0.32 + 0.68 * (0.5 + 0.5 * sin(uTime * aFreq + aPhase));
    gl_PointSize = clamp(aSize * uPixelRatio * (0.85 + 0.30 * twinkle), 1.6, 18.0);
    vAlpha = twinkle * (0.44 + 0.48 * aLayer);
    vTint = aTint;
  }
`;

const STARFIELD_FRAGMENT = /* glsl */ `
  precision highp float;

  varying float vAlpha;
  varying float vTint;

  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uOpacity;

  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float core = exp(-d * d * 24.0);
    float crossSpark = exp(-abs(p.x) * 24.0) * exp(-abs(p.y) * 4.8)
      + exp(-abs(p.y) * 24.0) * exp(-abs(p.x) * 4.8);
    float mask = clamp(core + crossSpark * 0.52, 0.0, 1.0);
    vec3 col = mix(uColorA, uColorB, vTint);
    gl_FragColor = vec4(mix(col, vec3(1.0), core * 0.58), mask * vAlpha * uOpacity);
  }
`;

const METEOR_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const METEOR_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  uniform vec3 uColor;
  uniform float uOpacity;

  void main() {
    float head = pow(clamp(vUv.x, 0.0, 1.0), 2.5);
    float width = exp(-pow((vUv.y - 0.5) * 4.2, 2.0));
    float headFlare = exp(-length((vUv - vec2(0.95, 0.5)) * vec2(9.5, 3.0)) * 2.0);
    float alpha = clamp(head * width + headFlare * 0.85, 0.0, 1.0) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(mix(uColor, vec3(1.0), head * 0.72), alpha);
  }
`;

const GLINT_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GLINT_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform vec3 uColor;
  uniform float uOpacity;

  void main() {
    vec2 p = vUv - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float core = exp(-d * d * 26.0);
    float spikes = exp(-abs(p.x) * 28.0) * exp(-abs(p.y) * 4.0)
      + exp(-abs(p.y) * 28.0) * exp(-abs(p.x) * 4.0);
    float alpha = clamp(core * 0.92 + spikes * 0.82, 0.0, 1.0) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.72), alpha);
  }
`;

interface GlintEntry {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  anchor: readonly [number, number];
  sizePx: number;
  phase: number;
}

interface MeteorLane {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  nextAt: number;
  startAt: number;
  duration: number;
  originU: number;
  originV: number;
  cycle: number;
}

export function createStarfieldNebulaEffect(config: StarfieldConfig): ThreeWallpaperEffectPlugin {
  let group: THREE.Group | null = null;
  let stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let meteors: MeteorLane[] = [];
  let glints: GlintEntry[] = [];
  let sceneRef: THREE.Scene | null = null;
  let lastRippleFired = false;

  const starSeeds: { u: number; v: number; layer: number; phase: number; freq: number; size: number; tint: number }[] = [];
  for (let i = 0; i < config.count; i++) {
    const s1 = fract(Math.sin(i * 127.1 + 311.7) * 43758.5453);
    const s2 = fract(Math.sin(i * 269.5 + 183.3) * 28461.9123);
    const s3 = fract(Math.sin(i * 419.2 + 97.1) * 19283.4712);
    const s4 = fract(Math.sin(i * 541.7 + 41.9) * 37129.1827);
    const layer = i % 3 === 0 ? 0.92 : i % 3 === 1 ? 0.52 : 0.16;
    starSeeds.push({
      u: 0.03 + s1 * 0.94,
      v: 0.02 + Math.pow(s2, 1.2) * config.maxYFraction,
      layer,
      phase: s3 * Math.PI * 2,
      freq: 1.0 + s4 * 2.3,
      size: 2.4 + layer * 4.5 + s4 * 2.6,
      tint: s4,
    });
  }

  function launchMeteor(lane: MeteorLane, now: number, offsetIdx: number) {
    if (!config.shootingStars) return;
    lane.startAt = now;
    lane.cycle += 1;
    const sA = fract(Math.sin(lane.cycle * 91.7 + offsetIdx * 37.1 + 13.3) * 43758.5453);
    const sB = fract(Math.sin(lane.cycle * 47.3 + offsetIdx * 53.7 + 29.1) * 18421.7321);
    const [minGap, maxGap] = config.shootingStars.intervalSeconds;
    lane.nextAt = now + minGap + sA * (maxGap - minGap);
    lane.originU = 0.20 + sA * 0.44;
    lane.originV = 0.04 + sB * (config.shootingStars.regionYMax * 0.62);
    lane.duration = 0.85 + sB * 0.45;
  }

  function syncProjection(projection: CoverProjection) {
    if (stars) {
      const posAttr = stars.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < starSeeds.length; i++) {
        const seed = starSeeds[i];
        const z = -1.4 + seed.layer * 1.1;
        const depthScale = (projection.cameraZ - z) / projection.cameraZ;
        const wx = (seed.u - 0.5) * projection.worldWidth * depthScale;
        const wy = (0.5 - seed.v) * projection.worldHeight * depthScale;
        posAttr.setXYZ(i, wx, wy, z);
      }
      posAttr.needsUpdate = true;
      stars.material.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, 1.5);
    }

    for (const item of glints) {
      const [wx, wy, wz] = artworkToWorld(projection, item.anchor[0], item.anchor[1], 0.08);
      item.mesh.position.set(wx, wy, wz);
      const sizeWorld = artworkRadiusToWorld(projection, item.sizePx, 0.08);
      item.mesh.scale.setScalar(sizeWorld);
    }
  }

  return {
    id: "starfield-nebula",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      group = new ctx.THREE.Group();

      const count = starSeeds.length;
      const positions = new Float32Array(count * 3);
      const phases = new Float32Array(count);
      const freqs = new Float32Array(count);
      const sizes = new Float32Array(count);
      const layers = new Float32Array(count);
      const tints = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        phases[i] = starSeeds[i].phase;
        freqs[i] = starSeeds[i].freq;
        sizes[i] = starSeeds[i].size;
        layers[i] = starSeeds[i].layer;
        tints[i] = starSeeds[i].tint;
      }
      const starGeo = new ctx.THREE.BufferGeometry();
      starGeo.setAttribute("position", new ctx.THREE.BufferAttribute(positions, 3));
      starGeo.setAttribute("aPhase", new ctx.THREE.BufferAttribute(phases, 1));
      starGeo.setAttribute("aFreq", new ctx.THREE.BufferAttribute(freqs, 1));
      starGeo.setAttribute("aSize", new ctx.THREE.BufferAttribute(sizes, 1));
      starGeo.setAttribute("aLayer", new ctx.THREE.BufferAttribute(layers, 1));
      starGeo.setAttribute("aTint", new ctx.THREE.BufferAttribute(tints, 1));

      const starMat = new ctx.THREE.ShaderMaterial({
        vertexShader: STARFIELD_VERTEX,
        fragmentShader: STARFIELD_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: ctx.THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: 1 },
          uParallax: { value: new ctx.THREE.Vector2(0, 0) },
          uColorA: { value: new ctx.THREE.Vector3(...config.primaryColor) },
          uColorB: { value: new ctx.THREE.Vector3(...config.secondaryColor) },
          uOpacity: { value: 0.78 },
        },
      });
      stars = new ctx.THREE.Points(starGeo, starMat);
      stars.frustumCulled = false;
      stars.renderOrder = 1;
      group.add(stars);

      meteors = [];
      if (config.shootingStars) {
        const laneCount = config.shootingStars.lanes ?? 1;
        for (let i = 0; i < laneCount; i++) {
          const meteorGeo = new ctx.THREE.PlaneGeometry(1.0, 0.045);
          const meteorMat = new ctx.THREE.ShaderMaterial({
            vertexShader: METEOR_VERTEX,
            fragmentShader: METEOR_FRAGMENT,
            transparent: true,
            depthWrite: false,
            blending: ctx.THREE.AdditiveBlending,
            uniforms: {
              uColor: { value: new ctx.THREE.Vector3(...config.shootingStars.color) },
              uOpacity: { value: 0 },
            },
          });
          const mesh = new ctx.THREE.Mesh(meteorGeo, meteorMat);
          mesh.renderOrder = 1;
          mesh.visible = false;
          group.add(mesh);
          meteors.push({
            mesh,
            nextAt: 2.2 + i * 4.5,
            startAt: -Infinity,
            duration: 1.0,
            originU: 0.45,
            originV: 0.08,
            cycle: i * 3,
          });
        }
      }

      glints = [];
      for (const spec of config.glints ?? []) {
        const gGeo = new ctx.THREE.PlaneGeometry(1, 1);
        const gMat = new ctx.THREE.ShaderMaterial({
          vertexShader: GLINT_VERTEX,
          fragmentShader: GLINT_FRAGMENT,
          transparent: true,
          depthWrite: false,
          blending: ctx.THREE.AdditiveBlending,
          uniforms: {
            uColor: { value: new ctx.THREE.Vector3(...(spec.color ?? config.secondaryColor)) },
            uOpacity: { value: 0 },
          },
        });
        const mesh = new ctx.THREE.Mesh(gGeo, gMat);
        mesh.renderOrder = 2;
        group.add(mesh);
        glints.push({
          mesh,
          anchor: spec.anchor,
          sizePx: spec.sizePx,
          phase: spec.phase,
        });
      }

      ctx.scene.add(group);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.5);

      if (stars) {
        stars.material.uniforms.uTime.value = frame.elapsed;
        stars.material.uniforms.uOpacity.value = (0.66 + 0.24 * frame.mood.energy) * intro;
        const pScale = frame.projection.worldWidth * 0.018 * frame.pointerActive;
        stars.material.uniforms.uParallax.value.set(
          -frame.pointerX * pScale,
          frame.pointerY * pScale * 0.72,
        );
      }

      if (meteors.length > 0 && config.shootingStars) {
        // Trigger a celebratory shooting star immediately when a mood ripple fires
        const rippleActive = frame.mood.ripple > 0.01 && frame.mood.ripple < 0.25;
        if (rippleActive && !lastRippleFired && frame.elapsed > 0.5) {
          launchMeteor(meteors[0], frame.elapsed, 9);
        }
        lastRippleFired = rippleActive;

        const rad = (config.shootingStars.angleDeg * Math.PI) / 180;
        const dirX = Math.cos(rad);
        const dirY = Math.sin(rad);
        const travel = frame.projection.worldWidth * 0.30;

        meteors.forEach((lane, i) => {
          if (frame.elapsed >= lane.nextAt && frame.elapsed > 0.5) {
            launchMeteor(lane, frame.elapsed, i);
          }
          const progress = (frame.elapsed - lane.startAt) / lane.duration;
          if (progress >= 0 && progress <= 1) {
            const startX = (lane.originU - 0.5) * frame.projection.worldWidth;
            const startY = (0.5 - lane.originV) * frame.projection.worldHeight;
            lane.mesh.position.set(
              startX + dirX * travel * progress,
              startY + dirY * travel * progress,
              -0.3,
            );
            lane.mesh.rotation.z = rad;
            const length = frame.projection.worldWidth * (0.11 + 0.06 * Math.sin(progress * Math.PI));
            lane.mesh.scale.set(length, length * 0.15, 1);
            lane.mesh.material.uniforms.uOpacity.value = Math.sin(progress * Math.PI) * 0.82 * intro;
            lane.mesh.visible = true;
          } else {
            lane.mesh.visible = false;
          }
        });
      }

      for (const item of glints) {
        const pulse = 0.38 + 0.62 * Math.pow(0.5 + 0.5 * Math.sin(frame.elapsed * 2.1 + item.phase), 2.0);
        const sizeWorld = artworkRadiusToWorld(frame.projection, item.sizePx, 0.08);
        item.mesh.scale.setScalar(sizeWorld * (0.88 + 0.40 * pulse));
        item.mesh.rotation.z = Math.sin(frame.elapsed * 0.75 + item.phase) * 0.18;
        item.mesh.material.uniforms.uOpacity.value = (0.48 + 0.48 * pulse) * intro;
      }
    },
    dispose() {
      if (group) sceneRef?.remove(group);
      stars?.geometry.dispose();
      stars?.material.dispose();
      for (const lane of meteors) {
        lane.mesh.geometry.dispose();
        lane.mesh.material.dispose();
      }
      for (const item of glints) {
        item.mesh.geometry.dispose();
        item.mesh.material.dispose();
      }
      group = null;
      stars = null;
      meteors = [];
      glints = [];
      sceneRef = null;
    },
  };
}

function fract(x: number): number {
  return x - Math.floor(x);
}
