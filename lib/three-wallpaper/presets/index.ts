import { CHARACTER_THEMES } from "../../character-themes";
import { getCharacterWallpaperRig } from "../../character-wallpaper-rigs";
import type { AnchorPx, RGBTuple, ThreeWallpaperStagePreset } from "../types";
import { GEMINI_PRISM_PRESET } from "./gemini-prism";

/**
 * The 3 Claude themes ship with dedicated hand-drawn multi-frame face & part
 * atlases (`claude-live/*`), so they remain on `puppet-wallpaper.ts`.
 * Chuhua paints its effects in Canvas 2D. All remaining characters use Three.js.
 */
export const CLAUDE_PUPPET_PRESET_IDS = new Set<string>([
  "character-claude-paper",
  "character-claude-lamp",
  "character-claude-autumn",
]);

const CELESTIAL_ORBIT_THEMES = new Map<string, "orbital" | "eclipse" | "moon">([
  ["character-gpt-orbit", "orbital"],
  ["character-grok-eclipse", "eclipse"],
  ["character-kimi-moon", "moon"],
  ["character-kitty-moon", "moon"],
]);

const OCEAN_TIDE_THEMES = new Set<string>([
  "character-whale-abyss",
  "character-whale-tide",
]);

const RAIN_STUDY_THEMES = new Set<string>([
  "character-claude-rainlight",
  "character-glm-ink",
  "character-qwen-porcelain",
]);

const GARDEN_BREEZE_THEMES = new Set<string>([
  "character-ernie-garden",
  "character-kitty-strawberry",
  "character-kitty-ribbon",
  "character-kitty-sakura-desk",
  "character-minimax-coral",
  "character-seed-scarf",
  "character-seed-soda",
]);

const BESPOKE_PRESETS = new Map<string, ThreeWallpaperStagePreset>([
  [GEMINI_PRISM_PRESET.id, GEMINI_PRISM_PRESET],
]);

const CHARACTER_BY_ID = new Map(CHARACTER_THEMES
  .filter((theme) => theme.group !== "chuhua")
  .map((theme) => [theme.id as string, theme]));

export function hexToRgb(hex: string): RGBTuple {
  const cleaned = hex.replace(/^#/, "");
  if (cleaned.length !== 6) return [0.72, 0.68, 0.92];
  const r = Number.parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = Number.parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = Number.parseInt(cleaned.slice(4, 6), 16) / 255;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return [0.72, 0.68, 0.92];
  }
  return [r, g, b];
}

function liftTint(rgb: RGBTuple, amount: number): RGBTuple {
  return [
    Math.min(1, rgb[0] + (1 - rgb[0]) * amount),
    Math.min(1, rgb[1] + (1 - rgb[1]) * amount),
    Math.min(1, rgb[2] + (1 - rgb[2]) * amount),
  ];
}

function deriveSecondary(rgb: RGBTuple, isDark: boolean): RGBTuple {
  if (isDark) {
    return liftTint([rgb[2] * 0.45 + rgb[0] * 0.55, rgb[0] * 0.25 + rgb[1] * 0.75, Math.min(1, rgb[2] + 0.14)], 0.28);
  }
  return liftTint(rgb, 0.48);
}

/** Returns true when a character preset should render via the Three.js stage engine. */
export function isThreeCharacterWallpaper(presetId: string | null | undefined): boolean {
  if (!presetId || CLAUDE_PUPPET_PRESET_IDS.has(presetId)) return false;
  return CHARACTER_BY_ID.has(presetId);
}

/**
 * Resolves a character-tailored Three.js stage preset across 6 distinct visual
 * personalities:
 * 1. `star-prism` (Gemini 娘 flagship 3D sanctuary)
 * 2. `celestial-orbit` (GPT Orbit / Grok Eclipse / Kimi Moon / Kitty Moon)
 * 3. `ocean-tide` (Whale Abyss / Whale Tide — caustics, water shimmer & rising bubbles)
 * 4. `rain-study` (Claude Rainlight slanted window rain / GLM Ink & Qwen Porcelain embers)
 * 5. `garden-breeze` (Ernie Garden / Kitty Strawberry & Ribbon / MiniMax Coral / Doubao)
 * 6. `cloud-sanctuary` (GPT Ivory / GPT Cloud / Whale Rice — sunlit mist & prism shards)
 */
export function resolveThreeWallpaperPreset(presetId: string | null | undefined): ThreeWallpaperStagePreset | undefined {
  if (!presetId || CLAUDE_PUPPET_PRESET_IDS.has(presetId)) return undefined;
  const bespoke = BESPOKE_PRESETS.get(presetId);
  if (bespoke) return bespoke;

  const theme = CHARACTER_BY_ID.get(presetId);
  if (!theme) return undefined;

  const accent = hexToRgb(theme.colors.accent);
  const secondary = deriveSecondary(accent, theme.isDark);
  const rig = getCharacterWallpaperRig(presetId);
  const anchor: AnchorPx = rig
    ? [Math.round(rig.head[0] - 48), Math.round(rig.head[1] + 92)]
    : [1220, 340];

  const base: Omit<ThreeWallpaperStagePreset, "personality" | "ambientMotes"> = {
    schemaVersion: 1,
    id: presetId,
    tier: "ambient-3d",
    isDark: theme.isDark,
    focusX: 0.8,
    focusY: 0.5,
    parallaxStrength: 0.85,
    accentColor: accent,
    secondaryColor: secondary,
    characterMotion: presetId === "character-kitty-sakura-desk"
      ? {
          breathIntensity: 0,
          headSwayIntensity: 0,
          hairSwayIntensity: 0,
        }
      : {
          breathIntensity: presetId === "character-whale-tide" ? 0 : 0.95,
          headSwayIntensity: 0.85,
          hairSwayIntensity: 1.15,
        },
    lightSpill: {
      anchor,
      radiusPx: 145,
      haloRadiusPx: 310,
      baseStrength: theme.isDark ? 0.16 : 0.11,
      color: accent,
    },
    cursorTrail: {
      colorA: theme.isDark ? liftTint(accent, 0.32) : accent,
      colorB: theme.isDark ? [1.0, 0.92, 0.72] : secondary,
      additive: theme.isDark,
      maxParticles: 28,
      opacity: theme.isDark ? 0.72 : 0.48,
    },
  };

  // Personality 2: Celestial Orbit / Eclipse / Moon
  const celestialStyle = CELESTIAL_ORBIT_THEMES.get(presetId);
  if (celestialStyle) {
    const isEclipse = celestialStyle === "eclipse";
    return {
      ...base,
      personality: "celestial-orbit",
      auroraRibbons: {
        colorA: accent,
        colorB: isEclipse ? [0.96, 0.72, 0.34] : secondary,
        colorC: [0.98, 0.90, 0.72],
        opacity: 0.21,
        speed: 0.9,
        additive: true,
        verticalCenter: 0.24,
        heightFraction: 0.42,
      },
      orbitalHalo: {
        anchor: isEclipse ? [1460, 460] : [Math.max(980, anchor[0] - 40), Math.max(200, anchor[1] - 35)],
        radiusPx: isEclipse ? 128 : 118,
        style: celestialStyle,
        colorA: accent,
        colorB: isEclipse ? [1.0, 0.84, 0.44] : liftTint(secondary, 0.3),
        opacity: isEclipse ? 0.62 : 0.52,
        tiltX: isEclipse ? 0.42 : 0.92,
        tiltY: isEclipse ? -0.24 : 0.36,
      },
      starfield: {
        count: 92,
        maxYFraction: 0.54,
        primaryColor: liftTint(accent, 0.48),
        secondaryColor: isEclipse ? [1.0, 0.86, 0.56] : secondary,
        shootingStars: {
          angleDeg: -26,
          intervalSeconds: [8.5, 16],
          color: liftTint(accent, 0.58),
          regionYMax: 0.36,
          lanes: 2,
        },
      },
      floatingParticles: {
        kind: "shard",
        count: 16,
        colorA: liftTint(accent, 0.25),
        colorB: isEclipse ? [1.0, 0.82, 0.45] : secondary,
        additive: true,
        speed: 0.65,
        sizeRangeWorld: [0.08, 0.18],
        opacity: 0.38,
        direction: "up",
      },
      ambientMotes: {
        count: 42,
        colorA: liftTint(accent, 0.28),
        colorB: isEclipse ? [1.0, 0.86, 0.52] : secondary,
        additive: true,
        speed: 0.82,
        sizeRangePx: [4.5, 13.0],
        opacity: 0.58,
        direction: "up",
      },
    };
  }

  // Personality 3: Ocean Abyss & Morning Tide
  if (OCEAN_TIDE_THEMES.has(presetId)) {
    return {
      ...base,
      personality: "ocean-tide",
      auroraRibbons: {
        colorA: theme.isDark ? [0.18, 0.78, 0.94] : [0.56, 0.86, 1.0],
        colorB: theme.isDark ? [0.44, 0.94, 0.98] : [0.92, 0.98, 1.0],
        colorC: [0.95, 0.99, 1.0],
        opacity: theme.isDark ? 0.20 : 0.13,
        speed: 0.78,
        additive: theme.isDark,
        verticalCenter: 0.22,
        heightFraction: 0.48,
      },
      waterShimmer: {
        rect: [0, 560, 780, 340],
        color: theme.isDark ? [0.40, 0.88, 0.98] : [0.76, 0.92, 1.0],
        intensity: theme.isDark ? 0.22 : 0.14,
        waveScale: 1.15,
      },
      floatingParticles: {
        kind: "bubble",
        count: 26,
        colorA: theme.isDark ? [0.46, 0.90, 1.0] : [0.58, 0.84, 0.98],
        colorB: [0.94, 0.99, 1.0],
        additive: theme.isDark,
        speed: 0.9,
        sizeRangeWorld: [0.09, 0.24],
        opacity: theme.isDark ? 0.54 : 0.44,
        direction: "up",
      },
      ambientMotes: {
        count: 38,
        colorA: theme.isDark ? [0.42, 0.86, 0.98] : liftTint(accent, 0.32),
        colorB: [0.94, 0.99, 1.0],
        additive: theme.isDark,
        speed: 0.86,
        sizeRangePx: [4.5, 13.0],
        opacity: theme.isDark ? 0.56 : 0.36,
        direction: "up",
      },
    };
  }

  // Personality 4: Rainlight Window & Ink/Porcelain Study
  if (RAIN_STUDY_THEMES.has(presetId)) {
    const isRain = presetId === "character-claude-rainlight";
    return {
      ...base,
      personality: "rain-study",
      auroraRibbons: {
        colorA: theme.isDark ? accent : [0.95, 0.86, 0.72],
        colorB: secondary,
        colorC: [0.98, 0.94, 0.86],
        opacity: theme.isDark ? 0.18 : 0.11,
        speed: 0.64,
        additive: theme.isDark,
        verticalCenter: 0.26,
        heightFraction: 0.44,
      },
      ...(isRain
        ? {
            rainStreaks: {
              count: 68,
              color: [0.95, 0.92, 0.86],
              opacity: 0.38,
              speed: 1.1,
              slope: 0.16,
              additive: false,
            },
          }
        : {
            floatingParticles: {
              kind: "shard",
              count: 20,
              colorA: theme.isDark ? [0.64, 0.80, 1.0] : [0.58, 0.62, 0.88],
              colorB: theme.isDark ? [0.98, 0.84, 0.56] : [0.92, 0.96, 1.0],
              additive: theme.isDark,
              speed: 0.62,
              sizeRangeWorld: [0.08, 0.20],
              opacity: theme.isDark ? 0.46 : 0.36,
              direction: "up",
            },
          }),
      ...(presetId === "character-glm-ink"
        ? {
            starfield: {
              count: 64,
              maxYFraction: 0.48,
              primaryColor: liftTint(accent, 0.42),
              secondaryColor: [0.96, 0.86, 0.64],
              shootingStars: {
                angleDeg: -22,
                intervalSeconds: [14, 24],
                color: [0.84, 0.90, 1.0],
                regionYMax: 0.32,
                lanes: 1,
              },
            },
          }
        : {}),
      ambientMotes: {
        count: 34,
        colorA: liftTint(accent, 0.3),
        colorB: theme.isDark ? [0.98, 0.88, 0.66] : [1.0, 0.96, 0.90],
        additive: theme.isDark,
        speed: isRain ? 0.95 : 0.66,
        sizeRangePx: [4.5, 12.0],
        opacity: theme.isDark ? 0.52 : 0.34,
        direction: isRain ? "down" : "drift",
      },
    };
  }

  // Personality 5: Garden Breeze / Petals & Soda Bubbles
  if (GARDEN_BREEZE_THEMES.has(presetId)) {
    const isSoda = presetId === "character-seed-soda";
    return {
      ...base,
      personality: "garden-breeze",
      auroraRibbons: {
        colorA: liftTint(accent, 0.38),
        colorB: secondary,
        colorC: [1.0, 0.97, 0.92],
        opacity: 0.11,
        speed: 0.68,
        additive: false,
        verticalCenter: 0.24,
        heightFraction: 0.40,
      },
      floatingParticles: {
        kind: isSoda ? "bubble" : "petal",
        count: isSoda ? 28 : 22,
        colorA: liftTint(accent, 0.22),
        colorB: isSoda ? [0.88, 0.92, 1.0] : [1.0, 0.94, 0.96],
        additive: false,
        speed: isSoda ? 0.95 : 0.68,
        sizeRangeWorld: isSoda ? [0.08, 0.22] : [0.11, 0.24],
        opacity: isSoda ? 0.46 : 0.52,
        direction: isSoda ? "up" : "down",
      },
      ambientMotes: {
        count: 32,
        colorA: liftTint(accent, 0.34),
        colorB: [1.0, 0.97, 0.92],
        additive: false,
        speed: 0.65,
        sizeRangePx: [5.0, 12.5],
        opacity: 0.36,
        direction: isSoda ? "up" : "drift",
      },
    };
  }

  // Personality 6: Cloud Sanctuary & Warm Daylight
  return {
    ...base,
    personality: "cloud-sanctuary",
    auroraRibbons: {
      colorA: liftTint(accent, 0.42),
      colorB: secondary,
      colorC: [1.0, 0.98, 0.93],
      opacity: 0.12,
      speed: 0.62,
      additive: false,
      verticalCenter: 0.25,
      heightFraction: 0.44,
    },
    floatingParticles: {
      kind: "shard",
      count: 18,
      colorA: liftTint(accent, 0.3),
      colorB: [1.0, 0.96, 0.88],
      additive: false,
      speed: 0.58,
      sizeRangeWorld: [0.09, 0.20],
      opacity: 0.38,
      direction: "drift",
    },
    ambientMotes: {
      count: 34,
      colorA: liftTint(accent, 0.32),
      colorB: [1.0, 0.98, 0.92],
      additive: false,
      speed: 0.64,
      sizeRangePx: [5.0, 13.0],
      opacity: 0.38,
      direction: "drift",
    },
  };
}

export const THREE_CHARACTER_WALLPAPER_IDS: readonly string[] = Object.freeze(
  CHARACTER_THEMES.map((theme) => theme.id).filter(isThreeCharacterWallpaper),
);
