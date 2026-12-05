import type * as THREE from "three";
import { getCharacterWallpaperRig } from "../character-wallpaper-rigs";
import { createAmbientMotesEffect } from "./effects/ambient-motes";
import { createAuroraRibbonsEffect } from "./effects/aurora-ribbons";
import { createBackdropPlaneEffect } from "./effects/backdrop-plane";
import { createCursorStardustEffect } from "./effects/cursor-stardust";
import { createFloatingDepthParticlesEffect } from "./effects/floating-petals";
import { createOrbitalHaloEffect } from "./effects/orbital-halo";
import { createPrismStarRigEffect } from "./effects/prism-star-rig";
import { createRainStreaksEffect } from "./effects/rain-streaks";
import { createStarfieldNebulaEffect } from "./effects/starfield-nebula";
import { createWaterShimmerEffect } from "./effects/water-shimmer";
import {
  computeCoverProjection,
  DEFAULT_STAGE_CAMERA_Z,
  DEFAULT_STAGE_FOV_DEG,
} from "./projection";
import type {
  CoverProjection,
  ThreeNamespace,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperMoodSignals,
  ThreeWallpaperStagePreset,
} from "./types";

const MAX_RENDER_PIXELS = 1_600_000;
const MAX_DPR = 1.5;

export interface ThreeWallpaperStage {
  readonly projection: CoverProjection;
  readonly effectIds: readonly string[];
  resize(cssWidth: number, cssHeight: number): void;
  render(params: {
    elapsed: number;
    delta: number;
    pointerX: number;
    pointerY: number;
    pointerActive: number;
    pointerVelocity?: number;
    mood: ThreeWallpaperMoodSignals;
  }): boolean;
  isContextLost(): boolean;
  dispose(): void;
}

export interface CreateThreeWallpaperStageOptions {
  readonly THREE: ThreeNamespace;
  readonly canvas: HTMLCanvasElement;
  readonly artwork: HTMLImageElement;
  readonly preset: ThreeWallpaperStagePreset;
  readonly extraEffects?: readonly ThreeWallpaperEffectPlugin[];
  readonly maxPixels?: number;
}

export function buildEffectsForPreset(
  preset: ThreeWallpaperStagePreset,
  extraEffects: readonly ThreeWallpaperEffectPlugin[] = [],
): ThreeWallpaperEffectPlugin[] {
  const effects: ThreeWallpaperEffectPlugin[] = [createBackdropPlaneEffect()];
  if (preset.auroraRibbons) effects.push(createAuroraRibbonsEffect(preset.auroraRibbons));
  if (preset.starfield) effects.push(createStarfieldNebulaEffect(preset.starfield));
  if (preset.waterShimmer) effects.push(createWaterShimmerEffect(preset.waterShimmer));
  if (preset.orbitalHalo) effects.push(createOrbitalHaloEffect(preset.orbitalHalo));
  if (preset.prismStar) effects.push(createPrismStarRigEffect(preset.prismStar));
  if (preset.rainStreaks) effects.push(createRainStreaksEffect(preset.rainStreaks));
  if (preset.floatingParticles) effects.push(createFloatingDepthParticlesEffect(preset.floatingParticles));
  effects.push(createAmbientMotesEffect(preset.ambientMotes));
  if (preset.cursorTrail) effects.push(createCursorStardustEffect(preset.cursorTrail));
  for (const custom of extraEffects) {
    effects.push(custom);
  }
  return effects;
}

/**
 * Single-canvas Three.js wallpaper stage renderer.
 * Renders pin-protected natural character breathing & hair sway (zero fake blink)
 * plus layered 3D atmospheric, focal, and interactive cursor effects.
 */
export function createThreeWallpaperStage(
  options: CreateThreeWallpaperStageOptions,
): ThreeWallpaperStage | null {
  const { THREE, canvas, artwork, preset } = options;
  const maxPixels = options.maxPixels ?? MAX_RENDER_PIXELS;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: false,
      antialias: true,
      depth: true,
      stencil: false,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });
  } catch {
    return null;
  }

  const gl = renderer.getContext();
  if (!gl || gl.isContextLost()) {
    renderer.dispose();
    return null;
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = true;
  renderer.setClearColor(0x000000, 1);

  const artworkTexture = new THREE.Texture(artwork);
  artworkTexture.colorSpace = THREE.NoColorSpace;
  artworkTexture.generateMipmaps = false;
  artworkTexture.minFilter = THREE.LinearFilter;
  artworkTexture.magFilter = THREE.LinearFilter;
  artworkTexture.wrapS = THREE.ClampToEdgeWrapping;
  artworkTexture.wrapT = THREE.ClampToEdgeWrapping;
  artworkTexture.needsUpdate = true;

  const scene = new THREE.Scene();
  const initialWidth = Math.max(1, canvas.clientWidth || artwork.naturalWidth);
  const initialHeight = Math.max(1, canvas.clientHeight || artwork.naturalHeight);
  let projection = computeCoverProjection({
    artworkWidth: artwork.naturalWidth,
    artworkHeight: artwork.naturalHeight,
    viewportWidth: initialWidth,
    viewportHeight: initialHeight,
    focusX: preset.focusX,
    focusY: preset.focusY,
    fovDeg: DEFAULT_STAGE_FOV_DEG,
    cameraZ: DEFAULT_STAGE_CAMERA_Z,
  });

  const camera = new THREE.PerspectiveCamera(
    projection.fovDeg,
    projection.viewportWidth / projection.viewportHeight,
    0.1,
    40,
  );
  camera.position.set(0, 0, projection.cameraZ);
  camera.lookAt(0, 0, 0);

  const characterRig = getCharacterWallpaperRig(preset.id);
  const effects = buildEffectsForPreset(preset, options.extraEffects);
  const mountedEffects: ThreeWallpaperEffectPlugin[] = [];
  try {
    for (const effect of effects) {
      mountedEffects.push(effect);
      effect.mount({
        THREE,
        scene,
        camera,
        artworkTexture,
        preset,
        projection,
        characterRig,
      });
    }
  } catch {
    for (const effect of mountedEffects) {
      try { effect.dispose(); } catch { /* ignore cleanup error */ }
    }
    artworkTexture.dispose();
    renderer.dispose();
    return null;
  }

  let disposed = false;

  function resize(cssWidth: number, cssHeight: number) {
    if (disposed || cssWidth <= 0 || cssHeight <= 0) return;
    const dpr = Math.min(
      window.devicePixelRatio || 1,
      MAX_DPR,
      Math.sqrt(maxPixels / (cssWidth * cssHeight)),
    );
    renderer.setDrawingBufferSize(cssWidth, cssHeight, dpr);

    projection = computeCoverProjection({
      artworkWidth: artwork.naturalWidth,
      artworkHeight: artwork.naturalHeight,
      viewportWidth: cssWidth,
      viewportHeight: cssHeight,
      focusX: preset.focusX,
      focusY: preset.focusY,
      fovDeg: DEFAULT_STAGE_FOV_DEG,
      cameraZ: DEFAULT_STAGE_CAMERA_Z,
    });
    camera.aspect = cssWidth / cssHeight;
    camera.updateProjectionMatrix();

    for (const effect of mountedEffects) {
      effect.resize(projection);
    }
  }

  function render(params: {
    elapsed: number;
    delta: number;
    pointerX: number;
    pointerY: number;
    pointerActive: number;
    pointerVelocity?: number;
    mood: ThreeWallpaperMoodSignals;
  }): boolean {
    if (disposed || gl.isContextLost()) return false;
    const frame = {
      elapsed: params.elapsed,
      delta: params.delta,
      pointerX: params.pointerX,
      pointerY: params.pointerY,
      pointerActive: params.pointerActive,
      pointerVelocity: params.pointerVelocity ?? 0,
      mood: params.mood,
      projection,
    };
    for (const effect of mountedEffects) {
      effect.update(frame);
    }
    renderer.render(scene, camera);
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const effect of mountedEffects) {
      try { effect.dispose(); } catch { /* ignore cleanup error */ }
    }
    mountedEffects.length = 0;
    artworkTexture.dispose();
    renderer.dispose();
    try {
      renderer.forceContextLoss();
    } catch {
      // Some software WebGL contexts disallow forceContextLoss after teardown.
    }
  }

  return {
    get projection() {
      return projection;
    },
    effectIds: Object.freeze(mountedEffects.map((effect) => effect.id)),
    resize,
    render,
    isContextLost: () => disposed || gl.isContextLost(),
    dispose,
  };
}
