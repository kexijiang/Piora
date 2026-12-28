"use client";

import { useBackground } from "@/hooks/useBackground";
import { useInterfaceTransparency } from "@/hooks/useInterfaceTransparency";
import { FLAGSHIP_THEMES_ENABLED, getFlagshipTheme } from "@/lib/appearance/flagship-themes";
import { getBackgroundMotionKind, getBackgroundPreset } from "@/lib/backgrounds";
import { BackgroundMotion } from "./BackgroundMotion";
import { CharacterBackgroundMotion } from "./CharacterBackgroundMotion";
import { FlagshipBackgroundMotion } from "./FlagshipBackgroundMotion";
import { StartupRenderReadyReporter } from "./StartupRenderReadyReporter";
import { ThreeCustomScriptHost } from "./ThreeCustomScriptHost";

/** Mount once near the application root so saved backgrounds apply at startup. */
export function BackgroundBootstrap() {
  const { preference, hydrated, generated } = useBackground();
  useInterfaceTransparency();
  const motionEnabled = preference.motionEnabled !== false;
  const customMotion = motionEnabled && preference.source !== "none"
    && (preference.source !== "generated" || Boolean(generated));

  let builtinMotion: React.ReactNode = null;
  if (preference.source === "builtin" && motionEnabled) {
    const kind = getBackgroundMotionKind(preference.presetId);
    if (kind === "glacier") {
      builtinMotion = <BackgroundMotion />;
    } else if (FLAGSHIP_THEMES_ENABLED && kind === "flagship") {
      const flagship = getFlagshipTheme(preference.presetId);
      builtinMotion = flagship ? (
        <FlagshipBackgroundMotion
          key={flagship.id}
          flagship={flagship}
          agentReactiveEnabled={preference.agentReactiveEnabled !== false}
          performanceEnabled={preference.performanceEnabled !== false}
        />
      ) : null;
    } else if (kind === "character") {
      const character = getBackgroundPreset(preference.presetId);
      builtinMotion = character ? (
        <CharacterBackgroundMotion key={character.id} preset={character} />
      ) : null;
    }
  }

  return (
    <>
      {builtinMotion}
      <ThreeCustomScriptHost
        presetId={preference.source === "builtin" ? preference.presetId : null}
        motionEnabled={customMotion}
        generated={generated}
      />
      {hydrated && (
        <StartupRenderReadyReporter
          preference={preference}
          customMotion={customMotion && !generated}
        />
      )}
    </>
  );
}
