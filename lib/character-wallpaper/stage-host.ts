import {
  getAgentThemeMoodSnapshot,
  subscribeAgentThemeMood,
} from "../appearance/agent-mood-store";
import { characterDirectorState, type CharacterState } from "../character-director-state";
import { createWallpaperFrameClock } from "../character-wallpaper-clock";
import { createThreeMoodController } from "../three-wallpaper/mood-controller";
import { hexToRgb } from "../three-wallpaper/presets";
import { WALLPAPER_COLORS_CHANGED } from "../appearance/theme-colors";
import type { ThreeWallpaperStage } from "../three-wallpaper/stage-engine";
import type { ThreeWallpaperDebugSnapshot, ThreeWallpaperStagePreset } from "../three-wallpaper/types";

const INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "[contenteditable=true]",
  "[role=button]",
  "[role=dialog]",
  "[role=menu]",
].join(", ");

interface ThreeWallpaperDebugApi {
  snapshot(): ThreeWallpaperDebugSnapshot;
  triggerGreet(): void;
  setElapsedForTest?(seconds: number): void;
  setDirectorOverride?(state: CharacterState | null): void;
}

declare global {
  interface Window {
    __pioraThreeWallpaperDebug?: ThreeWallpaperDebugApi;
  }
}

export type CharacterStage = Pick<ThreeWallpaperStage, "render" | "resize" | "dispose" | "effectIds"> & {
  triggerCue?(): void;
  setAccent?(color?: string): void;
};

type StageStyle = Pick<ThreeWallpaperStagePreset, "id" | "focusX" | "accentColor" | "secondaryColor"> & {
  tier: ThreeWallpaperDebugSnapshot["tier"];
};

/** Both renderers follow the same active surface, foreground clock and input policy. */
export function attachCharacterStage(
  canvas: HTMLCanvasElement,
  stage: CharacterStage,
  stagePreset: StageStyle,
  signal: AbortSignal,
) {
  canvas.className = "character-background-motion";
  canvas.dataset.characterBackground = stagePreset.id;
  canvas.dataset.focusX = String(stagePreset.focusX);
  canvas.setAttribute("aria-hidden", "true");

  const is2d = stagePreset.tier === "canvas-2d";
  const lostEvent = is2d ? "contextlost" : "webglcontextlost";
  const restoredEvent = is2d ? "contextrestored" : "webglcontextrestored";
  const clock = createWallpaperFrameClock(30);
  const moodController = createThreeMoodController(stagePreset.accentColor, stagePreset.secondaryColor);

  let moodSnapshot = getAgentThemeMoodSnapshot();
  let directorOverride: CharacterState | null = null;
  let frame: number | null = null;
  let elapsed = 0;
  let framesDrawn = 0;
  let width = 0;
  let height = 0;

  let aimX = 0;
  let aimY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let pointerActive = 0;
  let pointerVelocity = 0;
  let lastPointerAt = -Infinity;
  let lastGreetAt = -Infinity;
  let lastMoodSignals = moodController.step(0, moodSnapshot, "idle");

  const drawFrame = (delta: number) => {
    if (width <= 0 || height <= 0) return;
    const directorState = directorOverride ?? characterDirectorState.state();
    lastMoodSignals = moodController.step(delta, moodSnapshot, directorState);
    const drawn = stage.render({
      elapsed,
      delta,
      pointerX,
      pointerY,
      pointerActive,
      pointerVelocity,
      mood: lastMoodSignals,
    });
    if (drawn) {
      framesDrawn += 1;
      if (canvas.dataset.ready !== "true") canvas.dataset.ready = "true";
    }
  };

  // The picker fires continuously. Recolor the current scene without decoding
  // artwork again, recreating WebGL resources or restarting the animation.
  function refreshColors() {
    const root = document.documentElement;
    const channels = root.dataset.themeColors?.split(" ");
    const accent = channels?.includes("accent") && root.style.getPropertyValue("--accent");
    const panel = channels?.includes("panel") && root.style.getPropertyValue("--bg-panel");
    moodController.setColors(
      accent ? hexToRgb(accent) : stagePreset.accentColor,
      panel ? hexToRgb(panel) : stagePreset.secondaryColor,
    );
    stage.setAccent?.(accent || undefined);
    if (!frame && canvas.dataset.ready === "true") drawFrame(0);
  }

  function tick(now: number) {
    frame = null;
    if (!canRun()) {
      clock.reset();
      return;
    }
    const seconds = clock.sample(now);
    if (seconds !== null) {
      const delta = Math.min(seconds, 0.1);
      elapsed += delta;

      const approach = 1 - Math.exp(-delta * 6.5);
      const hasPointer = now - lastPointerAt < 2_500 ? 1 : 0;
      const prevX = pointerX;
      const prevY = pointerY;
      pointerX += ((hasPointer ? aimX : 0) - pointerX) * approach;
      pointerY += ((hasPointer ? aimY : 0) - pointerY) * approach;
      pointerActive += (hasPointer - pointerActive) * approach;
      pointerVelocity = delta > 0 ? Math.min(4, Math.hypot(pointerX - prevX, pointerY - prevY) / delta) : 0;

      drawFrame(delta);
    }
    frame = requestAnimationFrame(tick);
  }

  function canRun(): boolean {
    return !signal.aborted
      && canvas.isConnected
      && canvas.dataset.ready === "true"
      && !document.hidden
      && document.hasFocus();
  }

  function updatePlayback() {
    if (canRun()) {
      frame ??= requestAnimationFrame(tick);
      return;
    }
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    clock.reset();
  }

  function attachToVisibleSurface() {
    const body = document.body;
    const settings = body.querySelector(":scope > .settings-backdrop");
    const host = settings ?? (body.querySelector(":scope > .app-shell") ? body : null);
    if (host && canvas.parentElement !== host) {
      host.prepend(canvas);
    } else if (!host) {
      canvas.remove();
    }
    updatePlayback();
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    aimX = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width) * 2 - 1));
    aimY = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height) * 2 - 1));
    lastPointerAt = performance.now();
  }

  function onPointerUp(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
    const now = performance.now();
    if (now - lastGreetAt < 3_500) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const normX = (event.clientX - bounds.left) / bounds.width;
    // Chuhua scenes occupy the full plate. Keep the existing right-side greeting for 3D.
    if (stage.triggerCue && (canvas.parentElement !== document.body || window.getSelection()?.isCollapsed === false)) return;
    if (stage.triggerCue || normX >= 0.45) {
      lastGreetAt = now;
      lastPointerAt = now;
      characterDirectorState.greet();
      stage.triggerCue?.();
      moodController.triggerGreet();
    }
  }

  function onPointerLeave() {
    lastPointerAt = -Infinity;
  }

  function onContextLost(event: Event) {
    // For Canvas2D, preventing the default would opt out of automatic restoration.
    if (!is2d) event.preventDefault();
    delete canvas.dataset.ready;
    updatePlayback();
  }

  const onContextRestored = () => {
    stage.resize(width, height);
    drawFrame(0);
    updatePlayback();
  };

  const unsubscribeMood = subscribeAgentThemeMood(() => {
    const next = getAgentThemeMoodSnapshot();
    if (next.pulseKind === "completed" && next.pulseKey && next.pulseKey !== moodSnapshot.pulseKey) {
      stage.triggerCue?.();
    }
    moodSnapshot = next;
  });

  const surfaceObserver = new MutationObserver(attachToVisibleSurface);
  const sizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    width = rect.width;
    height = rect.height;
    stage.resize(width, height);
    drawFrame(0);
    updatePlayback();
  });

  const debugEnabled = typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("threeWallpaperDebug") === "1";

  const debugApi: ThreeWallpaperDebugApi = {
    snapshot: () => ({
      presetId: stagePreset.id,
      tier: stagePreset.tier,
      focusX: stagePreset.focusX,
      viewportWidth: width,
      viewportHeight: height,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      framesDrawn,
      effectIds: stage.effectIds,
      agentMood: lastMoodSignals.agentMood,
      directorState: lastMoodSignals.directorState,
      energy: lastMoodSignals.energy,
      companionCount: lastMoodSignals.companionCount,
      ripple: lastMoodSignals.ripple,
      greetSpin: lastMoodSignals.greetSpin,
    }),
    triggerGreet: () => {
      stage.triggerCue?.();
      moodController.triggerGreet();
      drawFrame(0.05);
    },
    setElapsedForTest: (seconds: number) => {
      elapsed = Math.max(0, seconds);
      drawFrame(0.05);
    },
    setDirectorOverride: (state: CharacterState | null) => {
      directorOverride = state;
      drawFrame(0.05);
    },
  };
  if (debugEnabled) {
    window.__pioraThreeWallpaperDebug = debugApi;
  }

  canvas.addEventListener(lostEvent, onContextLost);
  refreshColors();
  window.addEventListener(WALLPAPER_COLORS_CHANGED, refreshColors);
  canvas.addEventListener(restoredEvent, onContextRestored);
  document.addEventListener("visibilitychange", updatePlayback);
  window.addEventListener("focus", updatePlayback);
  window.addEventListener("blur", updatePlayback);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  surfaceObserver.observe(document.body, { childList: true });
  sizeObserver.observe(canvas);
  attachToVisibleSurface();

  const cleanup = () => {
    unsubscribeMood();
    if (debugEnabled && window.__pioraThreeWallpaperDebug === debugApi) {
      delete window.__pioraThreeWallpaperDebug;
    }
    canvas.removeEventListener(lostEvent, onContextLost);
    window.removeEventListener(WALLPAPER_COLORS_CHANGED, refreshColors);
    canvas.removeEventListener(restoredEvent, onContextRestored);
    document.removeEventListener("visibilitychange", updatePlayback);
    window.removeEventListener("focus", updatePlayback);
    window.removeEventListener("blur", updatePlayback);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    surfaceObserver.disconnect();
    sizeObserver.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    canvas.remove();
    stage.dispose();
  };

  if (signal.aborted) {
    cleanup();
    return;
  }
  signal.addEventListener("abort", cleanup, { once: true });
}
