import type { ThreeWallpaperStagePreset } from "../types";

/**
 * Bespoke flagship Three.js stage preset for Gemini 娘 · 星棱幻彩 (1672x941).
 *
 * Combines natural pin-protected breathing, rigid cursor-following head tilt,
 * and hair/tail breeze sway (with ZERO fake procedural eye-blinking) alongside:
 * 1. Volumetric cosmic aurora silk ribbons
 * 2. 3D faceted star prism + counter-rotating crystal cage + magic circle disc
 *    + starburst rays + 3 tilted astrolabe rings + 4 tumbling 3D micro-crystals
 *    + subagent companion starlets + 3D click burst fireworks
 * 3. Multi-depth 3D parallax starfield + dual shooting star lanes + crystal glints
 * 4. Starlight lake reflection shimmer
 * 5. Edge-framed depth bokeh motes + interactive 3D cursor stardust trail
 */
export const GEMINI_PRISM_PRESET: ThreeWallpaperStagePreset = Object.freeze<ThreeWallpaperStagePreset>({
  schemaVersion: 1,
  id: "character-gemini-prism",
  tier: "flagship-3d",
  personality: "star-prism",
  isDark: true,
  focusX: 0.8,
  focusY: 0.5,
  parallaxStrength: 1.0,
  accentColor: [0.72, 0.64, 0.96],       // #B7A3F4 lavender
  secondaryColor: [0.55, 0.90, 1.0],     // #8CEBFF prism cyan
  characterMotion: {
    breathIntensity: 1.0,
    headSwayIntensity: 0.9,
    hairSwayIntensity: 1.25,
  },
  lightSpill: {
    anchor: [1120, 321],                 // Floating star prism between her hands
    radiusPx: 102,
    haloRadiusPx: 225,
    baseStrength: 0.16,
    color: [0.78, 0.68, 0.98],
  },
  nebulaBand: {
    start: [500, 30],
    end: [930, 360],
    widthPx: 175,
    strength: 0.18,
    colorA: [0.58, 0.44, 0.94],
    colorB: [0.86, 0.68, 0.99],
  },
  auroraRibbons: {
    colorA: [0.56, 0.42, 0.96],
    colorB: [0.44, 0.86, 1.0],
    colorC: [0.96, 0.78, 0.56],
    opacity: 0.24,
    speed: 1.05,
    additive: true,
    verticalCenter: 0.24,
    heightFraction: 0.46,
  },
  prismStar: {
    anchor: [1120, 321],
    coreRadiusPx: 50,
    ringRadiusPx: 76,
    primaryColor: [0.75, 0.62, 0.99],    // Iridescent lavender
    secondaryColor: [0.54, 0.91, 1.0],   // Prism cyan
    highlightColor: [0.98, 0.86, 0.62],  // Champagne gold (matching her right eye & star core)
    ringCount: 3,
    dustCount: 38,
    richShowcase: true,
  },
  starfield: {
    count: 124,
    maxYFraction: 0.56,
    primaryColor: [0.84, 0.80, 1.0],
    secondaryColor: [0.98, 0.88, 0.68],
    shootingStars: {
      angleDeg: -31,
      intervalSeconds: [5.5, 11.5],
      color: [0.84, 0.90, 1.0],
      regionYMax: 0.38,
      lanes: 2,
    },
    glints: [
      { anchor: [1610, 88], sizePx: 48, phase: 0.4, color: [0.80, 0.74, 1.0] },
      { anchor: [1536, 143], sizePx: 32, phase: 2.2, color: [0.98, 0.86, 0.64] },
      { anchor: [826, 286], sizePx: 28, phase: 4.1, color: [0.92, 0.84, 1.0] },
      { anchor: [1365, 905], sizePx: 34, phase: 1.3, color: [0.68, 0.88, 1.0] },
    ],
  },
  waterShimmer: {
    rect: [0, 585, 760, 315],
    color: [0.68, 0.64, 0.98],
    intensity: 0.22,
    waveScale: 1.2,
  },
  floatingParticles: {
    kind: "shard",
    count: 20,
    colorA: [0.78, 0.68, 1.0],
    colorB: [0.98, 0.86, 0.62],
    additive: true,
    speed: 0.72,
    sizeRangeWorld: [0.09, 0.22],
    opacity: 0.42,
    direction: "up",
  },
  cursorTrail: {
    colorA: [0.82, 0.72, 1.0],
    colorB: [0.98, 0.86, 0.60],
    additive: true,
    maxParticles: 36,
    opacity: 0.82,
  },
  ambientMotes: {
    count: 54,
    colorA: [0.76, 0.66, 0.98],
    colorB: [0.97, 0.85, 0.60],
    additive: true,
    speed: 0.95,
    sizeRangePx: [5.0, 15.0],
    opacity: 0.68,
    direction: "up",
  },
});
