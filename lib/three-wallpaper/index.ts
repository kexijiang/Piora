export { createThreeMoodController, type ThreeMoodController } from "./mood-controller";
export { mountThreeCharacterWallpaper, type MountThreeWallpaperOptions } from "./mount-three-wallpaper";
export {
  CLAUDE_PUPPET_PRESET_IDS,
  isThreeCharacterWallpaper,
  resolveThreeWallpaperPreset,
  THREE_CHARACTER_WALLPAPER_IDS,
} from "./presets";
export { GEMINI_PRISM_PRESET } from "./presets/gemini-prism";
export {
  artworkRadiusToWorld,
  artworkToViewportUv,
  artworkToWorld,
  computeArtworkUvCrop,
  computeCoverProjection,
  DEFAULT_SAFE_READ_ZONE_X,
  DEFAULT_STAGE_CAMERA_Z,
  DEFAULT_STAGE_FOV_DEG,
  viewportToArtworkPx,
} from "./projection";
export {
  buildEffectsForPreset,
  createThreeWallpaperStage,
  type CreateThreeWallpaperStageOptions,
  type ThreeWallpaperStage,
} from "./stage-engine";
export type {
  AmbientMotesConfig,
  AnchorPx,
  AuroraRibbonsConfig,
  CharacterMotionConfig,
  CoverProjection,
  CursorTrailConfig,
  FloatingDepthParticlesConfig,
  OrbitalHaloConfig,
  PrismStarRigConfig,
  RainStreaksConfig,
  RectPx,
  RGBTuple,
  StageLightSpillConfig,
  StageNebulaBandConfig,
  StarfieldConfig,
  StarGlintConfig,
  ThreeNamespace,
  ThreeWallpaperDebugSnapshot,
  ThreeWallpaperEffectPlugin,
  ThreeWallpaperFrameContext,
  ThreeWallpaperMoodSignals,
  ThreeWallpaperMountContext,
  ThreeWallpaperStagePreset,
  WaterShimmerConfig,
} from "./types";
