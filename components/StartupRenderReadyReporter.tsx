"use client";

import { useEffect, useRef } from "react";
import { useCustomThreeScript } from "@/hooks/useCustomThreeScript";
import { getBackgroundMotionKind, type BackgroundPreference } from "@/lib/backgrounds";
import { isThreeCharacterWallpaper } from "@/lib/three-wallpaper/presets";

const RENDER_READY_FALLBACK_MS = 9_000;

/**
 * Coordinates with the desktop startup splash overlay (`pi:startup-render-ready`)
 * so the splash stays visible while initial hydration and active Three.js /
 * custom sandbox shaders compile and paint their first frame, then fades out.
 */
export function StartupRenderReadyReporter({
  preference,
  motionEnabled,
}: {
  preference: BackgroundPreference;
  motionEnabled: boolean;
}) {
  const { hydrated, enabled, source, runtimeStatus } = useCustomThreeScript();
  const reportedRef = useRef(false);

  const hasBackground = preference.source !== "none";
  const expectsCustomScript = hydrated
    && enabled
    && Boolean(source)
    && motionEnabled
    && hasBackground;
  const customScriptReady = !expectsCustomScript
    || (runtimeStatus !== "loading" && runtimeStatus !== "idle");

  const expectsThreeCharacter = preference.source === "builtin"
    && motionEnabled
    && getBackgroundMotionKind(preference.presetId) === "character"
    && isThreeCharacterWallpaper(preference.presetId);

  useEffect(() => {
    if (reportedRef.current) return;
    if (document.documentElement.classList.contains("desktop-pet-document")) return;

    const notifyReady = () => {
      if (reportedRef.current) return;
      reportedRef.current = true;
      document.documentElement.dataset.pioraRenderReady = "true";
      window.piDesktop?.notifyStartupRenderReady?.();
    };

    const failsafe = window.setTimeout(notifyReady, RENDER_READY_FALLBACK_MS);
    return () => window.clearTimeout(failsafe);
  }, []);

  useEffect(() => {
    if (reportedRef.current) return;
    if (document.documentElement.classList.contains("desktop-pet-document")) return;
    if (!hydrated || !customScriptReady) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let observer: MutationObserver | null = null;

    const schedulePaintConfirm = () => {
      if (reportedRef.current) return;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (reportedRef.current) return;
          reportedRef.current = true;
          document.documentElement.dataset.pioraRenderReady = "true";
          window.piDesktop?.notifyStartupRenderReady?.();
        });
      });
    };

    const isThreeCharacterReady = () =>
      !expectsThreeCharacter
      || reducedMotion
      || Boolean(document.querySelector('canvas[data-three-wallpaper="true"][data-ready="true"]'));

    if (isThreeCharacterReady()) {
      schedulePaintConfirm();
    } else {
      observer = new MutationObserver(() => {
        if (isThreeCharacterReady()) {
          observer?.disconnect();
          observer = null;
          schedulePaintConfirm();
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-ready"],
      });
    }

    return () => {
      observer?.disconnect();
      if (raf1 !== null) window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    };
  }, [customScriptReady, expectsThreeCharacter, hydrated]);

  return null;
}
