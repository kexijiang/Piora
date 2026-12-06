import {
  getAgentThemeMoodSnapshot,
  subscribeAgentThemeMood,
} from "../../appearance/agent-mood-store";
import { characterDirectorState } from "../../character-director-state";
import { createThreeMoodController } from "../mood-controller";
import type { RGBTuple } from "../types";
import { buildCustomThreeSandboxSrcdoc } from "./sandbox-document";

export type CustomThreeScriptRuntimeStatus =
  | "idle"
  | "loading"
  | "running"
  | "paused"
  | "error"
  | "unsupported";

export interface MountCustomThreeScriptOptions {
  readonly source: string;
  readonly isDark: boolean;
  readonly accentColor: RGBTuple;
  readonly secondaryColor: RGBTuple;
  readonly signal: AbortSignal;
  readonly onStatus?: (status: CustomThreeScriptRuntimeStatus, message?: string | null) => void;
}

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

let cachedRuntimePromise: Promise<ArrayBuffer> | null = null;
async function fetchLocalThreeRuntime(): Promise<ArrayBuffer> {
  cachedRuntimePromise ??= fetch("/api/backgrounds/three-runtime", {
    credentials: "same-origin",
    signal: AbortSignal.timeout(15_000),
  })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Failed to load local Three.js runtime (${res.status})`);
      return res.arrayBuffer();
    })
    .catch((err) => {
      cachedRuntimePromise = null;
      throw err;
    });
  return cachedRuntimePromise;
}

function createSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Mounts a user-supplied Three.js script inside an opaque-origin iframe
 * (`sandbox="allow-scripts"`, NO `allow-same-origin`) backed by a Dedicated
 * Worker + OffscreenCanvas.
 *
 * Host sends ONLY dimensions, normalized pointer, smoothed activity mood,
 * greet trigger, and pause state — never chat text or Electron IPC.
 */
export async function mountCustomThreeScript(options: MountCustomThreeScriptOptions): Promise<void> {
  const {
    source,
    isDark,
    accentColor,
    secondaryColor,
    signal,
    onStatus,
  } = options;

  if (signal.aborted) return;
  onStatus?.("loading", null);

  let runtimeBuffer: ArrayBuffer;
  try {
    runtimeBuffer = await fetchLocalThreeRuntime();
  } catch (err) {
    if (!signal.aborted) {
      const message = err instanceof Error ? err.message : "Unable to load local Three.js runtime";
      onStatus?.("error", message);
    }
    return;
  }
  if (signal.aborted) return;

  const token = createSessionToken();
  const iframe = document.createElement("iframe");
  iframe.className = "three-custom-script-layer";
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("tabindex", "-1");
  iframe.dataset.customThreeSandbox = "true";
  iframe.srcdoc = buildCustomThreeSandboxSrcdoc(token);

  const moodController = createThreeMoodController(accentColor, secondaryColor);
  let moodSnapshot = getAgentThemeMoodSnapshot();
  let bridgeReady = false;
  let workerReady = false;
  let initSent = false;
  let disposed = false;

  let width = Math.max(1, window.innerWidth || 1280);
  let height = Math.max(1, window.innerHeight || 720);
  let aimX = 0;
  let aimY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let pointerActive = 0;
  let lastPointerAt = -Infinity;
  let lastGreetAt = -Infinity;
  let stateInterval: ReturnType<typeof setInterval> | null = null;
  let bridgeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStateAt = performance.now();

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  function isPaused(): boolean {
    return document.hidden || !document.hasFocus() || reducedMotionQuery.matches || !iframe.isConnected;
  }

  function renderScale(): number {
    return Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1_000_000 / (width * height)));
  }

  function stopStateInterval() {
    if (stateInterval !== null) clearInterval(stateInterval);
    stateInterval = null;
  }

  function resetBridge() {
    stopStateInterval();
    if (bridgeTimer !== null) clearTimeout(bridgeTimer);
    bridgeTimer = null;
    bridgeReady = false;
    workerReady = false;
    initSent = false;
    delete iframe.dataset.ready;
  }

  function postToBridge(payload: Record<string, unknown>, transfer?: Transferable[]) {
    if (disposed || !iframe.contentWindow) return;
    try {
      iframe.contentWindow.postMessage({ ...payload, token }, "*", transfer);
    } catch {
      // Ignore postMessage failure during iframe teardown.
    }
  }

  function trySendInit() {
    if (disposed || initSent || !bridgeReady || !iframe.isConnected) return;
    initSent = true;
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      width = Math.round(rect.width);
      height = Math.round(rect.height);
    }
    // Clone the cached ArrayBuffer because transferring detaches the sent buffer.
    const transferableBuffer = runtimeBuffer.slice(0);
    postToBridge(
      {
        type: "init",
        width,
        height,
        dpr: renderScale(),
        isDark,
        accentColor,
        paused: isPaused(),
        reducedMotion: reducedMotionQuery.matches,
        threeRuntimeBuffer: transferableBuffer,
        userScriptSource: source,
      },
      [transferableBuffer],
    );
  }

  function pushResize() {
    if (workerReady) postToBridge({ type: "resize", width, height, dpr: renderScale() });
  }

  function pushState() {
    if (disposed || !workerReady) return;
    const now = performance.now();
    const dt = Math.min(0.15, Math.max(0.01, (now - lastStateAt) / 1000));
    lastStateAt = now;

    const hasPointer = now - lastPointerAt < 2_500 ? 1 : 0;
    const approach = 1 - Math.exp(-dt * 8);
    pointerX += ((hasPointer ? aimX : 0) - pointerX) * approach;
    pointerY += ((hasPointer ? aimY : 0) - pointerY) * approach;
    pointerActive += (hasPointer - pointerActive) * approach;

    const paused = isPaused();
    const signals = moodController.step(dt, moodSnapshot, characterDirectorState.state());
    postToBridge({
      type: "state",
      pointerX,
      pointerY,
      pointerActive,
      mood: signals.agentMood,
      directorState: signals.directorState,
      energy: signals.energy,
      companionCount: signals.companionCount,
      ripple: signals.ripple,
      paused,
      reducedMotion: reducedMotionQuery.matches,
    });
    if (iframe.dataset.ready === "true") {
      onStatus?.(paused ? "paused" : "running", null);
    }
    if (paused) stopStateInterval();
    else stateInterval ??= setInterval(pushState, 66);
  }

  function attachToVisibleSurface() {
    if (disposed) return;
    const body = document.body;
    const settings = body.querySelector(":scope > .settings-backdrop");
    const host = settings ?? (body.querySelector(":scope > .app-shell") ? body : null);
    if (!host) {
      if (iframe.isConnected) {
        resetBridge();
        iframe.remove();
      }
      return;
    }
    if (iframe.parentElement !== host) {
      const backdrop = host.querySelector(":scope > .character-background-performance")
        ?? host.querySelector(":scope > .character-background-motion");
      const before = backdrop ? backdrop.nextSibling : host.firstChild;
      if (iframe.isConnected && typeof host.moveBefore === "function") {
        // An ordinary reparent reloads an iframe and loses its worker.
        host.moveBefore(iframe, before);
      } else {
        resetBridge();
        host.insertBefore(iframe, before);
        bridgeTimer = setTimeout(() => fail("error", "Custom script sandbox did not start"), 18_000);
      }
    }
    trySendInit();
    pushState();
  }

  function fail(status: "error" | "unsupported", message: string) {
    cleanup();
    onStatus?.(status, message);
  }

  function onMessage(event: MessageEvent) {
    if (disposed || event.source !== iframe.contentWindow || event.origin !== "null") return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.token !== token) return;

    if (data.type === "bridge-ready") {
      bridgeReady = true;
      trySendInit();
      return;
    }
    if (data.type === "ready") {
      if (bridgeTimer !== null) clearTimeout(bridgeTimer);
      bridgeTimer = null;
      workerReady = true;
      pushResize();
      iframe.dataset.ready = "true";
      pushState();
      return;
    }
    if (data.type === "unsupported") {
      fail("unsupported", typeof data.message === "string" ? data.message : "Unsupported browser");
      return;
    }
    if (data.type === "error") {
      fail("error", typeof data.message === "string" ? data.message : "Custom script error");
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const bounds = iframe.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    aimX = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width) * 2 - 1));
    aimY = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height) * 2 - 1));
    lastPointerAt = performance.now();
  }

  function onPointerUp(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
    const now = performance.now();
    if (now - lastGreetAt < 3_000) return;
    lastGreetAt = now;
    lastPointerAt = now;
    if (workerReady && !isPaused()) {
      postToBridge({ type: "greet" });
    }
  }

  function onPointerLeave() {
    lastPointerAt = -Infinity;
  }

  const unsubscribeMood = subscribeAgentThemeMood(() => {
    moodSnapshot = getAgentThemeMoodSnapshot();
    pushState();
  });

  const surfaceObserver = new MutationObserver(attachToVisibleSurface);
  const sizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    pushResize();
  });

  window.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", pushState);
  window.addEventListener("focus", pushState);
  window.addEventListener("blur", pushState);
  reducedMotionQuery.addEventListener("change", pushState);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  surfaceObserver.observe(document.body, { childList: true });
  sizeObserver.observe(iframe);
  attachToVisibleSurface();

  function cleanup() {
    if (disposed) return;
    postToBridge({ type: "dispose" });
    disposed = true;
    unsubscribeMood();
    resetBridge();
    signal.removeEventListener("abort", cleanup);
    window.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", pushState);
    window.removeEventListener("focus", pushState);
    window.removeEventListener("blur", pushState);
    reducedMotionQuery.removeEventListener("change", pushState);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    surfaceObserver.disconnect();
    sizeObserver.disconnect();
    iframe.remove();
  }

  if (signal.aborted) {
    cleanup();
    return;
  }
  signal.addEventListener("abort", cleanup, { once: true });
}
