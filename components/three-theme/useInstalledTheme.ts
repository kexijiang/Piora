"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useBackground } from "@/hooks/useBackground";
import { useTheme } from "@/hooks/useTheme";
import { parsePreviousCharacterAppearance } from "@/lib/character-appearance";
import { type GeneratedTheme, themeFileName } from "@/lib/three-wallpaper/generated/contract";
import type { InstalledTheme } from "@/lib/three-wallpaper/generated/storage";

const BEFORE_GENERATION = "piora-before-generated-theme:v1";
const REDUCE_MOTION = "(prefers-reduced-motion: reduce)";
function watchReducedMotion(listener: () => void) {
  const query = window.matchMedia(REDUCE_MOTION);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const prefersStill = () => window.matchMedia(REDUCE_MOTION).matches;

/** The prior look is just a preference. Its original image and overlay stay in their own stores. */
export function useInstalledTheme() {
  const { theme, setThemeWithAction } = useTheme();
  const { preference, generated, busy, hydrated, hasStoredCustom, applyGeneratedTheme, applyBuiltinPreset, selectStoredCustom, setNone, setMotionEnabled } = useBackground();
  const reducedMotion = useSyncExternalStore(watchReducedMotion, prefersStill, () => false);

  const apply = useCallback((record: InstalledTheme) => {
    if (preference.source !== "generated") {
      try { localStorage.setItem(BEFORE_GENERATION, JSON.stringify({ theme, background: preference })); }
      catch { /* Private profiles can still use the current session. */ }
    }
    setThemeWithAction(record.mode, () => applyGeneratedTheme(record));
  }, [applyGeneratedTheme, preference, setThemeWithAction, theme]);

  const restore = useCallback(() => {
    let previous = null;
    try { previous = parsePreviousCharacterAppearance(localStorage.getItem(BEFORE_GENERATION)); }
    catch { /* Fall back to a plain palette. */ }
    const saved = previous;
    if (!saved) { setNone(); return; }
    setThemeWithAction(saved.theme, () => {
      const bg = saved.background;
      if (bg.source === "builtin" && bg.presetId) applyBuiltinPreset(bg.presetId, bg);
      else if (bg.source === "custom" && hasStoredCustom) void selectStoredCustom(bg);
      else setNone(bg);
    });
  }, [applyBuiltinPreset, hasStoredCustom, selectStoredCustom, setNone, setThemeWithAction]);

  return {
    apply, restore, active: generated, disabled: !hydrated || busy,
    reducedMotion, motionOff: preference.motionEnabled === false, setMotionEnabled,
  };
}

export function usePosterUrl(blob: Blob | undefined) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return blob ? url : undefined;
}

export function downloadGeneratedTheme(theme: GeneratedTheme) {
  const url = URL.createObjectURL(new Blob([theme.source], { type: "text/javascript;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = themeFileName(theme);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
