import {
  getAgentThemeMoodSnapshot,
  subscribeAgentThemeMood,
} from "../appearance/agent-mood-store";
import type { BackgroundPreset } from "../backgrounds";
import { characterDirectorState, type CharacterState } from "../character-director-state";
import { createWallpaperFrameClock } from "../character-wallpaper-clock";
import { createThreeMoodController } from "./mood-controller";
import { resolveThreeWallpaperPreset } from "./presets";
import { createThreeWallpaperStage } from "./stage-engine";
import type { ThreeWallpaperDebugSnapshot, ThreeWallpaperStagePreset } from "./types";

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
  canvas.className = "character-background-motion";
  canvas.dataset.characterBackground = preset.id;
  canvas.dataset.threeWallpaper = "true";
  canvas.dataset.threeTier = stagePreset.tier;
  canvas.dataset.focusX = String(stagePreset.focusX);
  canvas.setAttribute("aria-hidden", "true");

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
    // Trigger greeting star-spin when clicking the right-hand character stage area.
    if (normX >= 0.45) {
      lastGreetAt = now;
      lastPointerAt = now;
      characterDirectorState.greet();
      moodController.triggerGreet();
    }
  }

  function onPointerLeave() {
    lastPointerAt = -Infinity;
  }

  function onContextLost(event: Event) {
    event.preventDefault();
    delete canvas.dataset.ready;
    updatePlayback();
  }

  const onContextRestored = () => {
    stage.resize(width, height);
    drawFrame(0);
    updatePlayback();
  };

  const unsubscribeMood = subscribeAgentThemeMood(() => {
    moodSnapshot = getAgentThemeMoodSnapshot();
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

  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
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
    canvas.removeEventListener("webglcontextlost", onContextLost);
    canvas.removeEventListener("webglcontextrestored", onContextRestored);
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
