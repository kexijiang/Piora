import type * as THREE from "three";
import type { AgentThemeMood } from "../appearance/agent-mood-store";
import type { CharacterState } from "../character-director-state";
import type { CharacterWallpaperRig } from "../character-wallpaper-rigs";

export type ThreeNamespace = typeof THREE;

export type RGBTuple = readonly [r: number, g: number, b: number];
export type AnchorPx = readonly [x: number, y: number];
export type RectPx = readonly [x: number, y: number, width: number, height: number];

export interface CoverProjection {
  readonly artworkWidth: number;
  readonly artworkHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly focusX: number;
  readonly focusY: number;
  readonly coverScale: number;
  readonly visibleWidth: number;
  readonly visibleHeight: number;
  readonly cropLeft: number;
  readonly cropTop: number;
  readonly fovDeg: number;
  readonly cameraZ: number;
  readonly worldWidth: number;
  readonly worldHeight: number;
  /** Viewport normalized X below which chat text lives and highlights stay quiet. */
  readonly safeReadZoneX: number;
}

export interface StageLightSpillConfig {
  readonly anchor: AnchorPx;
  readonly radiusPx: number;
  readonly haloRadiusPx: number;
  readonly baseStrength: number;
  readonly color?: RGBTuple;
}

export interface StageNebulaBandConfig {
  readonly start: AnchorPx;
  readonly end: AnchorPx;
  readonly widthPx: number;
  readonly strength: number;
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
}

export interface CharacterMotionConfig {
  /** Subtle chest breathing intensity (0 disables). Zero fake eye blinking. */
  readonly breathIntensity: number;
  /** Rigid head sway & subtle cursor follow (0 disables). */
  readonly headSwayIntensity: number;
  /** Loose hair, tail, scarf, or cloak breeze sway (0 disables). */
  readonly hairSwayIntensity: number;
}

export interface AuroraRibbonsConfig {
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
  readonly colorC: RGBTuple;
  readonly opacity: number;
  readonly speed: number;
  readonly additive: boolean;
  /** Vertical placement band in normalized screen Y (0 = top, 1 = bottom). */
  readonly verticalCenter: number;
  readonly heightFraction: number;
}

export interface CursorTrailConfig {
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
  readonly additive: boolean;
  readonly maxParticles?: number;
  readonly opacity: number;
}

export interface OrbitalHaloConfig {
  readonly anchor: AnchorPx;
  readonly radiusPx: number;
  readonly style: "orbital" | "eclipse" | "moon";
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
  readonly opacity: number;
  readonly tiltX: number;
  readonly tiltY: number;
}

export interface RainStreaksConfig {
  readonly count: number;
  readonly color: RGBTuple;
  readonly opacity: number;
  readonly speed: number;
  readonly slope: number;
  readonly additive: boolean;
}

export interface FloatingDepthParticlesConfig {
  readonly kind: "petal" | "bubble" | "shard";
  readonly count: number;
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
  readonly additive: boolean;
  readonly speed: number;
  readonly sizeRangeWorld: readonly [min: number, max: number];
  readonly opacity: number;
  readonly direction: "up" | "drift" | "down";
}

export interface PrismStarRigConfig {
  readonly anchor: AnchorPx;
  readonly coreRadiusPx: number;
  readonly ringRadiusPx: number;
  readonly primaryColor: RGBTuple;
  readonly secondaryColor: RGBTuple;
  readonly highlightColor: RGBTuple;
  readonly ringCount?: 2 | 3;
  readonly dustCount?: number;
  /** Enables floating 3D micro-crystals, magic circle disc, starburst rays, and click bursts. */
  readonly richShowcase?: boolean;
}

export interface StarGlintConfig {
  readonly anchor: AnchorPx;
  readonly sizePx: number;
  readonly phase: number;
  readonly color?: RGBTuple;
}

export interface StarfieldConfig {
  readonly count: number;
  readonly maxYFraction: number;
  readonly primaryColor: RGBTuple;
  readonly secondaryColor: RGBTuple;
  readonly shootingStars?: {
    readonly angleDeg: number;
    readonly intervalSeconds: readonly [min: number, max: number];
    readonly color: RGBTuple;
    readonly regionYMax: number;
    readonly lanes?: 1 | 2;
  };
  readonly glints?: readonly StarGlintConfig[];
}

export interface WaterShimmerConfig {
  readonly rect: RectPx;
  readonly color: RGBTuple;
  readonly intensity: number;
  readonly waveScale?: number;
}

export interface AmbientMotesConfig {
  readonly count: number;
  readonly colorA: RGBTuple;
  readonly colorB: RGBTuple;
  readonly additive: boolean;
  readonly speed: number;
  readonly sizeRangePx: readonly [min: number, max: number];
  readonly opacity: number;
  readonly direction: "up" | "drift" | "down";
}

/**
 * Serializable declarative preset for a Three.js character stage.
 * Designed so future custom user theme packs can author presets cleanly
 * without touching internal app stores or DOM hosts.
 */
export interface ThreeWallpaperStagePreset {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly tier: "flagship-3d" | "ambient-3d";
  readonly personality?: "star-prism" | "celestial-orbit" | "ocean-tide" | "rain-study" | "garden-breeze" | "cloud-sanctuary";
  readonly isDark: boolean;
  readonly focusX: number;
  readonly focusY: number;
  readonly parallaxStrength: number;
  readonly accentColor: RGBTuple;
  readonly secondaryColor: RGBTuple;
  readonly characterMotion?: CharacterMotionConfig;
  readonly lightSpill?: StageLightSpillConfig;
  readonly nebulaBand?: StageNebulaBandConfig;
  readonly auroraRibbons?: AuroraRibbonsConfig;
  readonly orbitalHalo?: OrbitalHaloConfig;
  readonly prismStar?: PrismStarRigConfig;
  readonly starfield?: StarfieldConfig;
  readonly waterShimmer?: WaterShimmerConfig;
  readonly rainStreaks?: RainStreaksConfig;
  readonly floatingParticles?: FloatingDepthParticlesConfig;
  readonly cursorTrail?: CursorTrailConfig;
  readonly ambientMotes: AmbientMotesConfig;
}

export interface ThreeWallpaperMoodSignals {
  readonly agentMood: AgentThemeMood;
  readonly directorState: CharacterState;
  readonly energy: number;
  readonly orbitSpeed: number;
  readonly ringExpansion: number;
  readonly inwardPull: number;
  readonly typingTilt: number;
  readonly companionCount: number;
  readonly ripple: number;
  readonly greetSpin: number;
  readonly accentR: number;
  readonly accentG: number;
  readonly accentB: number;
}

export interface ThreeWallpaperFrameContext {
  readonly elapsed: number;
  readonly delta: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly pointerActive: number;
  readonly pointerVelocity: number;
  readonly mood: ThreeWallpaperMoodSignals;
  readonly projection: CoverProjection;
}

export interface ThreeWallpaperMountContext {
  readonly THREE: ThreeNamespace;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly artworkTexture: THREE.Texture;
  readonly preset: ThreeWallpaperStagePreset;
  readonly projection: CoverProjection;
  readonly characterRig?: CharacterWallpaperRig;
}

/**
 * Extensible plugin contract for Three.js wallpaper effect layers.
 * Each module owns its own geometries, materials, and disposal.
 */
export interface ThreeWallpaperEffectPlugin {
  readonly id: string;
  mount(ctx: ThreeWallpaperMountContext): void;
  resize(projection: CoverProjection): void;
  update(frame: ThreeWallpaperFrameContext): void;
  dispose(): void;
}

export interface ThreeWallpaperDebugSnapshot {
  readonly presetId: string;
  readonly tier: ThreeWallpaperStagePreset["tier"] | "canvas-2d";
  readonly focusX: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly framesDrawn: number;
  readonly effectIds: readonly string[];
  readonly agentMood: AgentThemeMood;
  readonly directorState: CharacterState;
  readonly energy: number;
  readonly companionCount: number;
  readonly ripple: number;
  readonly greetSpin: number;
}
