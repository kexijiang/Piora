import type * as THREE from "three";
import { artworkToWorld } from "../projection";
import type {
  CoverProjection,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMountContext,
  WaterShimmerConfig,
} from "../types";

const WATER_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform float uIntensity;
  uniform float uWaveScale;
  uniform vec3 uColor;

  void main() {
    // Feathered elliptical edge mask so the water band melts seamlessly into the painting
    vec2 centered = (vUv - 0.5) * 2.0;
    float edgeMask = 1.0 - smoothstep(0.35, 1.0, length(centered * vec2(1.0, 1.08)));
    if (edgeMask <= 0.002) discard;

    // Gentle horizontal water caustics + slow shimmering vertical reflection streaks
    float yBand = vUv.y * uWaveScale;
    float w1 = sin(yBand * 16.0 - uTime * 1.15 + sin(vUv.x * 11.0 + uTime * 0.42) * 1.4);
    float w2 = sin(yBand * 27.0 + uTime * 0.82 - cos(vUv.x * 17.0 - uTime * 0.35) * 1.1);
    float glint = pow(max(0.0, 0.5 + 0.3 * w1 + 0.2 * w2), 4.2);

    // Subtle horizontal reflection fade stronger near water center/right
    float columnMask = smoothstep(0.05, 0.45, vUv.x) * (1.0 - smoothstep(0.75, 1.0, vUv.x));
    float alpha = glint * edgeMask * (0.45 + 0.55 * columnMask) * uIntensity;
    if (alpha < 0.003) discard;

    gl_FragColor = vec4(uColor, alpha);
  }
`;

export function createWaterShimmerEffect(config: WaterShimmerConfig): ThreeWallpaperEffectPlugin {
  let mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  let sceneRef: THREE.Scene | null = null;

  function syncProjection(projection: CoverProjection) {
    if (!mesh) return;
    const [x, y, width, height] = config.rect;
    const [x0, y0] = artworkToWorld(projection, x, y, 0.02);
    const [x1, y1] = artworkToWorld(projection, x + width, y + height, 0.02);
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const w = Math.max(0.01, Math.abs(x1 - x0));
    const h = Math.max(0.01, Math.abs(y0 - y1));
    mesh.position.set(cx, cy, 0.02);
    mesh.scale.set(w, h, 1);
  }

  return {
    id: "water-shimmer",
    mount(ctx: ThreeWallpaperMountContext) {
      sceneRef = ctx.scene;
      const geometry = new ctx.THREE.PlaneGeometry(1, 1);
      const material = new ctx.THREE.ShaderMaterial({
        vertexShader: WATER_VERTEX,
        fragmentShader: WATER_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: ctx.THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
          uWaveScale: { value: config.waveScale ?? 1.0 },
          uColor: { value: new ctx.THREE.Vector3(...config.color) },
        },
      });
      mesh = new ctx.THREE.Mesh(geometry, material);
      mesh.renderOrder = 1;
      ctx.scene.add(mesh);
      syncProjection(ctx.projection);
    },
    resize(projection) {
      syncProjection(projection);
    },
    update(frame: ThreeWallpaperFrameContext) {
      if (!mesh) return;
      const intro = frame.elapsed <= 0.0001 ? 0 : Math.min(1, frame.elapsed / 0.5);
      mesh.material.uniforms.uTime.value = frame.elapsed;
      mesh.material.uniforms.uIntensity.value = config.intensity * (0.85 + 0.3 * frame.mood.energy) * intro;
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
