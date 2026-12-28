import type { BackgroundPreset } from "../backgrounds";
import { attachCharacterStage } from "../character-wallpaper/stage-host";
import { resolveThreeWallpaperPreset } from "./presets";
import { createThreeWallpaperStage } from "./stage-engine";
import type { ThreeWallpaperStagePreset } from "./types";

async function decodeImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  signal.throwIfAborted();
  const image = new Image();
  const cancel = () => image.removeAttribute("src");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    return image;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export interface MountThreeWallpaperOptions {
  readonly preset: Pick<BackgroundPreset, "id" | "asset">;
  readonly signal: AbortSignal;
  readonly onFailure?: (error: unknown) => void;
  readonly stagePresetOverride?: ThreeWallpaperStagePreset;
}

/**
 * Mounts a Three.js dynamic wallpaper onto the currently visible host surface
 * (`body` or `.settings-backdrop`), keeping the 30fps cap,
 * focus/visibility pause and reduced-motion compliance.
 */
export async function mountThreeCharacterWallpaper(options: MountThreeWallpaperOptions): Promise<void> {
  const { preset, signal, onFailure } = options;
  const stagePreset = options.stagePresetOverride ?? resolveThreeWallpaperPreset(preset.id);
  if (!stagePreset || signal.aborted) return;

  const [artwork, THREE] = await Promise.all([
    decodeImage(preset.asset, signal),
    import("three"),
  ]);
  if (signal.aborted) return;

  const canvas = document.createElement("canvas");
  canvas.dataset.threeWallpaper = "true";
  canvas.dataset.threeTier = stagePreset.tier;

  const stage = createThreeWallpaperStage({
    THREE,
    canvas,
    artwork,
    preset: stagePreset,
  });

  if (!stage) {
    onFailure?.(new Error("WebGL is unavailable for this wallpaper."));
    return;
  }

  attachCharacterStage(canvas, stage, stagePreset, signal);
}
