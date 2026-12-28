"use client";

import { useEffect } from "react";
import { reportCustomThreeScriptRuntimeStatus, useCustomThreeScript } from "@/hooks/useCustomThreeScript";
import { hexToRgb, resolveThreeWallpaperPreset } from "@/lib/three-wallpaper/presets";
import type { RGBTuple } from "@/lib/three-wallpaper/types";
import type { InstalledTheme } from "@/lib/three-wallpaper/generated/storage";

const DEFAULT_DARK_ACCENT: RGBTuple = [0.72, 0.64, 0.96];
const DEFAULT_LIGHT_ACCENT: RGBTuple = [0.36, 0.56, 0.88];

export function ThreeCustomScriptHost({
  presetId,
  motionEnabled,
  generated,
}: {
  presetId: string | null;
  motionEnabled: boolean;
  generated?: InstalledTheme;
}) {
  const custom = useCustomThreeScript();
  const hydrated = Boolean(generated) || custom.hydrated;
  const enabled = Boolean(generated) || custom.enabled;
  const source = generated?.source ?? custom.source;
  const updatedAt = generated?.installedAt ?? custom.updatedAt;

  useEffect(() => {
    if (!hydrated || !enabled || !source || !motionEnabled) {
      if (!enabled) reportCustomThreeScriptRuntimeStatus("idle", null);
      else if (!motionEnabled) reportCustomThreeScriptRuntimeStatus("paused", null);
      return;
    }
    if (document.documentElement.classList.contains("desktop-pet-document")) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: no-preference)");
    let stop: (() => void) | undefined;

    function syncMount() {
      stop?.();
      stop = undefined;
      if (!motionQuery.matches || !source) {
        reportCustomThreeScriptRuntimeStatus("paused", null);
        return;
      }

      const controller = new AbortController();
      stop = () => controller.abort();

      const stagePreset = resolveThreeWallpaperPreset(presetId);
      const isDark = generated ? generated.mode === "dark"
        : stagePreset?.isDark ?? document.documentElement.dataset.themeMode === "dark";
      const accentColor = generated ? hexToRgb(generated.accent)
        : stagePreset?.accentColor ?? (isDark ? DEFAULT_DARK_ACCENT : DEFAULT_LIGHT_ACCENT);
      const secondaryColor = stagePreset?.secondaryColor ?? accentColor;

      void import("@/lib/three-wallpaper/custom-script/mount-custom-script")
        .then(({ mountCustomThreeScript }) => {
          if (controller.signal.aborted) return;
          return mountCustomThreeScript({
            source,
            isDark,
            accentColor,
            secondaryColor,
            signal: controller.signal,
            onStatus: (status, message) => {
              if (!controller.signal.aborted) {
                reportCustomThreeScriptRuntimeStatus(status, message ?? null);
              }
            },
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            reportCustomThreeScriptRuntimeStatus("error", "Failed to initialize sandbox host");
          }
        });
    }

    motionQuery.addEventListener("change", syncMount);
    syncMount();
    return () => {
      motionQuery.removeEventListener("change", syncMount);
      stop?.();
    };
  }, [enabled, generated, hydrated, motionEnabled, presetId, source, updatedAt]);

  return null;
}
