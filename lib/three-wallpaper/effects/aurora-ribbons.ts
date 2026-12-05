import type * as THREE from "three";
import type {
  AuroraRibbonsConfig,
  CoverProjection,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
} from "../types";

const AURORA_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform float uRibbonIndex;

  varying vec2 vUv;
  varying float vWave;

  void main() {
    vUv = uv;
    vec3 pos = position;
    float waveA = sin(uv.x * 5.2 + uTime * (0.62 + uRibbonIndex * 0.14) + uRibbonIndex * 2.1);
    float waveB = cos(uv.x * 9.0 - uTime * 0.45 + uv.y * 2.5 + uRibbonIndex);
    float amp = (0.14 + 0.10 * uEnergy);
    pos.y += (waveA * 0.65 + waveB * 0.35) * amp;
    pos.z += sin(uv.x * 4.0 + uTime * 0.5 + uRibbonIndex * 1.7) * 0.25;
    vWave = 0.5 + 0.5 * waveA;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const AURORA_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying float vWave;

  uniform float uTime;
  uniform float uOpacity;
  uniform float uRibbonIndex;
  uniform float uSafeReadZoneX;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;
  uniform vec3 uMoodAccent;

  float hash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    // Flowing vertical aurora curtains / cosmic silk streaks
    float flowX = vUv.x * 4.6 + uTime * (0.12 + 0.03 * uRibbonIndex) + uRibbonIndex * 1.3;
    float n1 = noise(vec2(flowX, vUv.y * 2.2 - uTime * 0.08));
    float n2 = noise(vec2(flowX * 2.1 - uTime * 0.09, vUv.y * 4.0 + 1.7));
    float curtain = smoothstep(0.24, 0.88, n1 * 0.62 + n2 * 0.38);

    // Soft vertical bell fade + tapered left/right edges
    float vFade = pow(sin(vUv.y * 3.14159265), 1.65);
    float hFade = smoothstep(0.0, 0.18, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));

    // Gently lower aurora brightness over the left chat corridor while staying rich across upper sky & right stage
    float corridorCalm = mix(0.55, 1.0, smoothstep(uSafeReadZoneX - 0.18, uSafeReadZoneX + 0.08, vUv.x));

    vec3 col = mix(uColorA, uColorB, clamp(vUv.x * 0.75 + vWave * 0.35, 0.0, 1.0));
    col = mix(col, uColorC, pow(n2, 1.8) * 0.62);
    col = mix(col, uMoodAccent, 0.25);

    float alpha = curtain * vFade * hFade * corridorCalm * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createAuroraRibbonsEffect(config: AuroraRibbonsConfig): ThreeWallpaperEffectPlugin {
  let group: THREE.Group | null = null;
  let ribbons: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  let sceneRef: THREE.Scene | null = null;

  function syncProjection(projection: CoverProjection) {
    if (!group || ribbons.length === 0) return;
    ribbons.forEach((mesh, i) => {
      const z = -0.65 - i * 0.28;
      const depthScale = (projection.cameraZ - z) / projection.cameraZ;
      const w = projection.worldWidth * 1.06 * depthScale;
      const h = projection.worldHeight * config.heightFraction * (1 + i * 0.16) * depthScale;
      const centerY = (0.5 - (config.verticalCenter + (i - 0.5) * 0.055)) * projection.worldHeight * depthScale;
      mesh.position.set(0, centerY, z);
      mesh.scale.set(w, h, 1);
      mesh.material.uniforms.uSafeReadZoneX.value = projection.safeReadZoneX;
    });
  }

  return {
    id: "aurora-ribbons",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      group = new ctx.THREE.Group();
      ribbons = [];

      for (let i = 0; i < 2; i++) {
        const geometry = new ctx.THREE.PlaneGeometry(1, 1, 36, 6);
        const material = new ctx.THREE.ShaderMaterial({
          vertexShader: AURORA_VERTEX,
          fragmentShader: AURORA_FRAGMENT,
          transparent: true,
          depthWrite: false,
          side: ctx.THREE.DoubleSide,
          blending: config.additive ? ctx.THREE.AdditiveBlending : ctx.THREE.NormalBlending,
          uniforms: {
            uTime: { value: 0 },
            uEnergy: { value: 0.2 },
            uRibbonIndex: { value: i },
            uOpacity: { value: 0 },
            uSafeReadZoneX: { value: ctx.projection.safeReadZoneX },
            uColorA: { value: new ctx.THREE.Vector3(...config.colorA) },
            uColorB: { value: new ctx.THREE.Vector3(...config.colorB) },
            uColorC: { value: new ctx.THREE.Vector3(...config.colorC) },
            uMoodAccent: { value: new ctx.THREE.Vector3(...config.colorA) },
          },
        });
        const mesh = new ctx.THREE.Mesh(geometry, material);
        mesh.rotation.z = i === 0 ? -0.14 : -0.06;
        mesh.renderOrder = 0;
        mesh.frustumCulled = false;
        group.add(mesh);
        ribbons.push(mesh);
      }

      ctx.scene.add(group);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!group) return;
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.65);
      const pX = -frame.pointerX * frame.pointerActive * frame.projection.worldWidth * 0.015;
      const pY = frame.pointerY * frame.pointerActive * frame.projection.worldHeight * 0.012;
      group.position.set(pX, pY, 0);

      ribbons.forEach((mesh, i) => {
        const u = mesh.material.uniforms;
        u.uTime.value = frame.elapsed * config.speed;
        u.uEnergy.value = frame.mood.energy;
        u.uOpacity.value = config.opacity * (i === 0 ? 1.0 : 0.72) * (0.78 + 0.52 * frame.mood.energy) * intro;
        u.uMoodAccent.value.set(frame.mood.accentR, frame.mood.accentG, frame.mood.accentB);
      });
    },
    dispose() {
      if (group) sceneRef?.remove(group);
      for (const mesh of ribbons) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      ribbons = [];
      group = null;
      sceneRef = null;
    },
  };
}
