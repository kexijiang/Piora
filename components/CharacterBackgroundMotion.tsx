import { useEffect } from "react";
import type { BackgroundPreset } from "@/lib/backgrounds";
import { CLAUDE_PUPPET_PRESET_IDS, isThreeCharacterWallpaper } from "@/lib/three-wallpaper/presets";

export function CharacterBackgroundMotion({
  preset,
  live2dEnabled,
}: {
  preset: BackgroundPreset;
  live2dEnabled: boolean;
}) {
  const { id, asset } = preset;

  useEffect(() => {
    if (document.documentElement.classList.contains("desktop-pet-document")) return;
    const isPuppet = CLAUDE_PUPPET_PRESET_IDS.has(id);
    const isThreeStage = isThreeCharacterWallpaper(id);
    if (!isPuppet && !isThreeStage) return;

    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    let stop: (() => void) | undefined;

    function updateMotion() {
      stop?.();
      stop = undefined;
      if (!motion.matches) return;

      const controller = new AbortController();
      stop = () => controller.abort();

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
          .catch(() => {
            // The static prepainted wallpaper remains visible if the puppet rig cannot load.
          });
        return;
      }

      void import("@/lib/three-wallpaper/mount-three-wallpaper")
        .then(({ mountThreeCharacterWallpaper }) => {
          if (!controller.signal.aborted) {
            return mountThreeCharacterWallpaper({
              preset: { id, asset },
              live2dEnabled,
              signal: controller.signal,
            });
          }
        })
        .catch(() => {
          // The static prepainted wallpaper remains visible if WebGL/Three.js fails to initialize.
        });
    }

    motion.addEventListener("change", updateMotion);
    updateMotion();
    return () => {
      motion.removeEventListener("change", updateMotion);
      stop?.();
    };
  }, [asset, id, live2dEnabled]);

  return null;
}
