import {
  getAgentThemeMoodSnapshot,
  subscribeAgentThemeMood,
} from "../appearance/agent-mood-store";
import { TIDE_PERFORMANCE_BACKGROUND_ID, type BackgroundPreset } from "../backgrounds";
import { characterDirectorState, type CharacterState } from "../character-director-state";
import { createWallpaperFrameClock } from "../character-wallpaper-clock";
import { createThreeMoodController } from "./mood-controller";
import { resolveThreeWallpaperPreset } from "./presets";
import { createThreeWallpaperStage, type ThreeWallpaperStage } from "./stage-engine";
import type { ThreeWallpaperDebugSnapshot, ThreeWallpaperStagePreset } from "./types";

const TIDE_PERFORMANCE = {
  actor: "/themes/character-backgrounds/performances/whale-tide-actor.webm",
  stage: "/themes/character-backgrounds/performances/whale-tide-stage.webp",
};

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
  readonly live2dEnabled: boolean;
  readonly signal: AbortSignal;
  readonly onFailure?: (error: unknown) => void;
  readonly stagePresetOverride?: ThreeWallpaperStagePreset;
}

/**
 * Mounts a Three.js dynamic wallpaper onto the currently visible host surface
 * (`body` or `.settings-backdrop`), keeping 30fps cap, focus/visibility pause,
 * reduced-motion compliance, and optional whale-tide video handoff.
 */
export async function mountThreeCharacterWallpaper(options: MountThreeWallpaperOptions): Promise<void> {
  const { preset, live2dEnabled, signal, onFailure } = options;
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

  const stage: ThreeWallpaperStage | null = createThreeWallpaperStage({
    THREE,
    canvas,
    artwork,
    preset: stagePreset,
  });

  const clip = live2dEnabled && preset.id === TIDE_PERFORMANCE_BACKGROUND_ID
    ? TIDE_PERFORMANCE
    : undefined;
  if (!stage && !clip) {
    onFailure?.(new Error("WebGL is unavailable for this wallpaper."));
    return;
  }

  const clock = createWallpaperFrameClock(clip ? 60 : 30);
  const moodController = createThreeMoodController(stagePreset.accentColor, stagePreset.secondaryColor);

  let moodSnapshot = getAgentThemeMoodSnapshot();
  let directorOverride: CharacterState | null = null;
  let frame: number | null = null;
  let elapsed = 0;
  let activeSeconds = 0;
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

  // Optional experimental whale-tide video clip handoff
  let nextPerformance = 3;
  let performing = false;
  let playRequest = 0;
  let stageReady = false;
  let performanceFailed = false;
  const film = clip ? document.createElement("video") : null;
  if (film && clip) {
    film.className = "character-background-performance";
    film.setAttribute("aria-hidden", "true");
    film.muted = true;
    film.playsInline = true;
    film.disablePictureInPicture = true;
    film.preload = "metadata";
    const position = `${stagePreset.focusX * 100}% 50%`;
    film.style.objectPosition = position;
    film.style.backgroundPosition = position;
    film.src = clip.actor;
    const stageImg = new Image();
    stageImg.src = clip.stage;
    void stageImg.decode().then(() => {
      if (signal.aborted || performanceFailed) return;
      film.style.backgroundImage = `url("${clip.stage}")`;
      nextPerformance = Math.max(nextPerformance, activeSeconds + 0.55);
      stageReady = true;
    }, failPerformance);
  }

  function finishPerformance() {
    if (!performing || !film) return;
    performing = false;
    playRequest += 1;
    film.pause();
    if (!film.dataset.playing) return;
    delete film.dataset.playing;
    drawFrame(0);
  }

  function failPerformance(error?: unknown) {
    if (performanceFailed || signal.aborted) return;
    performanceFailed = true;
    stageReady = false;
    finishPerformance();
    onFailure?.(error instanceof Error ? error : new Error(film?.error?.message || "Character performance media could not be loaded."));
  }

  function playFilm() {
    if (!film || !performing || !film.paused) return;
    const request = ++playRequest;
    void film.play().catch(error => {
      if (request === playRequest) failPerformance(error);
    });
  }

  function showFilm() {
    if (performing && film && !film.paused) {
      film.dataset.playing = "true";
    }
  }

  function drawFrame(delta: number): boolean {
    if (!stage || width <= 0 || height <= 0) return false;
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
    return drawn;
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
      activeSeconds += delta;
      elapsed += delta;

      const approach = 1 - Math.exp(-delta * 6.5);
      const hasPointer = now - lastPointerAt < 2_500 ? 1 : 0;
      const prevX = pointerX;
      const prevY = pointerY;
      pointerX += ((hasPointer ? aimX : 0) - pointerX) * approach;
      pointerY += ((hasPointer ? aimY : 0) - pointerY) * approach;
      pointerActive += (hasPointer - pointerActive) * approach;
      pointerVelocity = delta > 0 ? Math.min(4, Math.hypot(pointerX - prevX, pointerY - prevY) / delta) : 0;

      if (!film?.dataset.playing) {
        drawFrame(delta);
      }

      if (film && stageReady && !performing && activeSeconds >= nextPerformance) {
        performing = true;
        nextPerformance = activeSeconds + 40;
        if (film.error) film.load();
        film.currentTime = 0;
        playFilm();
      }
    }
    frame = requestAnimationFrame(tick);
  }

  function canRun(): boolean {
    return !signal.aborted
      && canvas.isConnected
      && (canvas.dataset.ready === "true" || Boolean(film))
      && !document.hidden
      && document.hasFocus();
  }

  function updatePlayback() {
    if (canRun()) {
      playFilm();
      frame ??= requestAnimationFrame(tick);
      return;
    }
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    clock.reset();
    playRequest += 1;
    film?.pause();
  }

  function attachToVisibleSurface() {
    const body = document.body;
    const settings = body.querySelector(":scope > .settings-backdrop");
    const host = settings ?? (body.querySelector(":scope > .app-shell") ? body : null);
    if (host && canvas.parentElement !== host) {
      host.prepend(canvas);
      if (film) canvas.after(film);
    } else if (!host) {
      canvas.remove();
      film?.remove();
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

  function onContextRestored() {
    stage?.resize(width, height);
    drawFrame(0);
    updatePlayback();
  }

  const unsubscribeMood = subscribeAgentThemeMood(() => {
    moodSnapshot = getAgentThemeMoodSnapshot();
  });

  const surfaceObserver = new MutationObserver(attachToVisibleSurface);
  const sizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    width = rect.width;
    height = rect.height;
    stage?.resize(width, height);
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
      effectIds: stage?.effectIds ?? [],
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
  film?.addEventListener("playing", showFilm);
  film?.addEventListener("ended", finishPerformance);
  film?.addEventListener("error", failPerformance);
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
    film?.removeEventListener("playing", showFilm);
    film?.removeEventListener("ended", finishPerformance);
    film?.removeEventListener("error", failPerformance);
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
    if (film) {
      film.pause();
      film.remove();
      film.removeAttribute("src");
      film.load();
    }
    stage?.dispose();
  };

  if (signal.aborted) {
    cleanup();
    return;
  }
  signal.addEventListener("abort", cleanup, { once: true });
}
