import type { AgentThemeMood, AgentThemeMoodSnapshot } from "../appearance/agent-mood-store";
import type { CharacterState } from "../character-director-state";
import type { RGBTuple, ThreeWallpaperMoodSignals } from "./types";

const COLOR_THINKING: RGBTuple = [0.64, 0.72, 1.0];
const COLOR_WORKING: RGBTuple = [0.46, 0.88, 0.98];
const COLOR_REVIEW: RGBTuple = [0.97, 0.78, 0.42];
const COLOR_COMPLETED: RGBTuple = [0.98, 0.84, 0.62];
const COLOR_ERROR: RGBTuple = [0.94, 0.48, 0.62];

interface MoodTarget {
  energy: number;
  orbitSpeed: number;
  ringExpansion: number;
  inwardPull: number;
  typingTilt: number;
  color: RGBTuple;
}

export interface ThreeMoodController {
  setColors(accent: RGBTuple, secondary: RGBTuple): void;
  triggerRipple(): void;
  triggerGreet(): void;
  step(
    delta: number,
    snapshot: Pick<AgentThemeMoodSnapshot, "mood" | "runningSubagentCount" | "pulseKey" | "pulseKind">,
    directorState: CharacterState,
  ): ThreeWallpaperMoodSignals;
}

function mixRgb(a: RGBTuple, b: RGBTuple, t: number): RGBTuple {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function resolveMoodTarget(
  baseAccent: RGBTuple,
  baseSecondary: RGBTuple,
  agentMood: AgentThemeMood,
  directorState: CharacterState,
): MoodTarget {
  // Prioritize urgent approval/error/completion states, then active work states.
  if (agentMood === "review" || directorState === "waiting_approval") {
    return {
      energy: 0.72,
      orbitSpeed: 1.15,
      ringExpansion: 0.68,
      inwardPull: 0.15,
      typingTilt: 0,
      color: mixRgb(baseAccent, COLOR_REVIEW, 0.78),
    };
  }
  if (agentMood === "failed" || directorState === "error") {
    return {
      energy: 0.56,
      orbitSpeed: 0.62,
      ringExpansion: 0.35,
      inwardPull: 0,
      typingTilt: 0,
      color: mixRgb(baseAccent, COLOR_ERROR, 0.76),
    };
  }
  if (agentMood === "completed" || directorState === "success") {
    return {
      energy: 0.94,
      orbitSpeed: 1.75,
      ringExpansion: 0.85,
      inwardPull: 0,
      typingTilt: 0,
      color: mixRgb(baseAccent, COLOR_COMPLETED, 0.72),
    };
  }
  if (directorState === "working_tools" || agentMood === "running") {
    return {
      energy: 0.84,
      orbitSpeed: 1.95,
      ringExpansion: 0.95,
      inwardPull: 0.35,
      typingTilt: 0,
      color: mixRgb(baseSecondary, COLOR_WORKING, 0.65),
    };
  }
  if (directorState === "thinking" || directorState === "streaming" || agentMood === "waiting") {
    return {
      energy: 0.74,
      orbitSpeed: 1.55,
      ringExpansion: 0.88,
      inwardPull: 0.82,
      typingTilt: 0,
      color: mixRgb(baseAccent, COLOR_THINKING, 0.58),
    };
  }
  if (directorState === "user_typing") {
    return {
      energy: 0.36,
      orbitSpeed: 1.12,
      ringExpansion: 0.28,
      inwardPull: 0.18,
      typingTilt: 1,
      color: mixRgb(baseAccent, baseSecondary, 0.3),
    };
  }
  if (directorState === "sleepy") {
    return {
      energy: 0.08,
      orbitSpeed: 0.42,
      ringExpansion: 0,
      inwardPull: 0,
      typingTilt: 0,
      color: baseAccent,
    };
  }
  return {
    energy: 0.22,
    orbitSpeed: 0.82,
    ringExpansion: 0.08,
    inwardPull: 0,
    typingTilt: 0,
    color: baseAccent,
  };
}

/**
 * Converts discrete Piora agent moods and director states into smooth,
 * damped continuous signals for 3D Three.js stage animations.
 */
export function createThreeMoodController(
  baseAccent: RGBTuple,
  baseSecondary: RGBTuple,
): ThreeMoodController {
  let energy = 0.22;
  let orbitSpeed = 0.82;
  let ringExpansion = 0.08;
  let inwardPull = 0;
  let typingTilt = 0;
  let accentR = baseAccent[0];
  let accentG = baseAccent[1];
  let accentB = baseAccent[2];
  let companionCount = 0;

  let rippleActive = false;
  let ripple = 0;
  let greetActive = false;
  let greetSpin = 0;
  let lastPulseKey: string | null = null;
  let lastDirectorState: CharacterState = "idle";

  function triggerRipple() {
    rippleActive = true;
    ripple = 0.001;
  }

  function triggerGreet() {
    greetActive = true;
    greetSpin = 0.001;
    triggerRipple();
  }

  return {
    setColors(accent, secondary) {
      baseAccent = accent;
      baseSecondary = secondary;
      [accentR, accentG, accentB] = accent;
    },
    triggerRipple,
    triggerGreet,
    step(delta, snapshot, directorState) {
      const dt = Math.max(0, Math.min(delta, 0.15));
      if (snapshot.pulseKey && snapshot.pulseKey !== lastPulseKey) {
        lastPulseKey = snapshot.pulseKey;
        if (
          snapshot.pulseKind === "completed"
          || snapshot.pulseKind === "review"
          || snapshot.pulseKind === "started"
          || snapshot.pulseKind === "failed"
        ) {
          triggerRipple();
        }
      }
      if (directorState === "greet" && lastDirectorState !== "greet") {
        triggerGreet();
      } else if (directorState === "success" && lastDirectorState !== "success") {
        triggerRipple();
      }
      lastDirectorState = directorState;

      const target = resolveMoodTarget(baseAccent, baseSecondary, snapshot.mood, directorState);
      const smooth = dt > 0 ? 1 - Math.exp(-dt * 4.2) : 1;
      const colorSmooth = dt > 0 ? 1 - Math.exp(-dt * 3.0) : 1;

      energy += (target.energy - energy) * smooth;
      orbitSpeed += (target.orbitSpeed - orbitSpeed) * smooth;
      ringExpansion += (target.ringExpansion - ringExpansion) * smooth;
      inwardPull += (target.inwardPull - inwardPull) * smooth;
      typingTilt += (target.typingTilt - typingTilt) * smooth;
      accentR += (target.color[0] - accentR) * colorSmooth;
      accentG += (target.color[1] - accentG) * colorSmooth;
      accentB += (target.color[2] - accentB) * colorSmooth;

      const targetCompanions = Math.max(0, Math.min(5, Math.round(snapshot.runningSubagentCount || 0)));
      companionCount += (targetCompanions - companionCount) * smooth;

      if (rippleActive && dt > 0) {
        ripple += dt / 1.55;
        if (ripple >= 1) {
          ripple = 0;
          rippleActive = false;
        }
      }

      if (greetActive && dt > 0) {
        greetSpin += dt / 1.35;
        if (greetSpin >= 1) {
          greetSpin = 0;
          greetActive = false;
        }
      }

      return {
        agentMood: snapshot.mood,
        directorState,
        energy,
        orbitSpeed,
        ringExpansion,
        inwardPull,
        typingTilt,
        companionCount,
        ripple,
        greetSpin,
        accentR,
        accentG,
        accentB,
      };
    },
  };
}
