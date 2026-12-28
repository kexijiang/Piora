import { useEffect } from "react";
import type { BackgroundPreset } from "@/lib/backgrounds";
import { CLAUDE_PUPPET_PRESET_IDS, isThreeCharacterWallpaper } from "@/lib/three-wallpaper/presets";
import { setCharacterMotionFailure } from "@/lib/character-wallpaper/motion-status";
import { findChuhuaTheme } from "@/lib/character-wallpaper/chuhua/themes";

export function CharacterBackgroundMotion({ preset }: { preset: BackgroundPreset }) {
  const { id, asset } = preset;

  useEffect(() => {
    if (document.documentElement.classList.contains("desktop-pet-document")) return;
    const isPuppet = CLAUDE_PUPPET_PRESET_IDS.has(id);
    const isThreeStage = isThreeCharacterWallpaper(id);
    const chuhua = findChuhuaTheme(id);
    if (!isPuppet && !isThreeStage && !chuhua) return;

    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    let stop: (() => void) | undefined;

    function updateMotion() {
      stop?.();
      stop = undefined;
      setCharacterMotionFailure(null);
      if (!motion.matches) return;

      const controller = new AbortController();
      stop = () => controller.abort();
      const reportFailure = (error: unknown) => {
        if (controller.signal.aborted) return;
        setCharacterMotionFailure(id);
        const action = isPuppet ? "load character puppet wallpaper" : "mount dynamic character wallpaper";
        console.warn(`[piora] Failed to ${action} (${id}):`, error);
      };

      if (chuhua) {
        void import("@/lib/character-wallpaper/chuhua/stage")
          .then(({ mountChuhuaWallpaper }) => {
            if (!controller.signal.aborted) mountChuhuaWallpaper(chuhua, controller.signal);
          })
          .catch(reportFailure);
        return;
      }

      if (isPuppet) {
        void import("@/lib/character-wallpaper/puppet-wallpaper")
          .then(({ mountPuppetWallpaper }) => {
            if (!controller.signal.aborted) {
              const folder = id.slice("character-".length);
              return mountPuppetWallpaper(
                id,
                "/themes/character-backgrounds/claude-live/" + folder,
                controller.signal,
              );
            }
          })
          .catch(reportFailure);
        return;
      }

      void import("@/lib/three-wallpaper/mount-three-wallpaper")
        .then(({ mountThreeCharacterWallpaper }) => {
          if (!controller.signal.aborted) {
            return mountThreeCharacterWallpaper({
              preset: { id, asset },
              signal: controller.signal,
              onFailure: reportFailure,
            });
          }
        })
        .catch(reportFailure);
    }

    motion.addEventListener("change", updateMotion);
    updateMotion();
    return () => {
      motion.removeEventListener("change", updateMotion);
      stop?.();
    };
  }, [asset, id]);

  return null;
}
