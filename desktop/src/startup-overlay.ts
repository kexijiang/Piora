import { app, WebContentsView, type BrowserWindow } from "electron";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readLastLaunchedVersion } from "./desktop-state.js";
import type { Logger } from "./logger.js";
import { createStartupWindow } from "./startup-coordinator.js";
import {
  createStartupDocument,
  isStartupDocumentUrl,
  loadStartupMedia,
  STARTUP_CONTINUE_CHANNEL,
  STARTUP_FADE_OUT_MS,
  STARTUP_MEDIA_TIMEOUT_MS,
  STARTUP_MINIMUM_PLAY_MS,
  STARTUP_POST_LOAD_RENDER_WAIT_MS,
  STARTUP_RENDER_READY_CHANNEL,
} from "./startup-scene.js";

export interface ParallelStartupHandoff {
  window: BrowserWindow;
  usesOverlay: boolean;
  ready: Promise<number>;
  finished: Promise<void>;
  finish(): void;
  ensureVisible(): void;
  markAppLoaded(): void;
}

export interface StartupOverlayDeps {
  createView?: () => WebContentsView;
  minPlayMs?: number;
  postLoadWaitMs?: number;
  fadeOutMs?: number;
  mediaTimeoutMs?: number;
  loadMedia?: typeof loadStartupMedia;
  createDocument?: typeof createStartupDocument;
  writeFile?: typeof writeFileSync;
}

/**
 * Coordinates an always-on startup splash overlay (`WebContentsView`) mounted
 * above `mainWindow.contentView` so the main Next.js UI and Three.js wallpapers
 * load and compile shaders in parallel underneath while the startup animation
 * plays, then fades out smoothly once rendering reports ready.
 */
export function createParallelStartupWindow(
  log: Logger,
  createMainWindowShell: (log: Logger) => { window: BrowserWindow; initialState: { maximized: boolean } },
  portableSmoke: boolean,
  deps: StartupOverlayDeps = {},
): ParallelStartupHandoff {
  if (portableSmoke) {
    const direct = createStartupWindow(log, createMainWindowShell, true);
    return { ...direct, usesOverlay: false, markAppLoaded() {} };
  }

  const { window, initialState } = createMainWindowShell(log);
  const mainWebContents = window.webContents;

  const previousVersion = readLastLaunchedVersion(app.getPath("userData"), log);
  const firstLaunchOfVersion = previousVersion !== app.getVersion();
  const updated = Boolean(previousVersion) && firstLaunchOfVersion;
  const mediaDirectory = app.isPackaged
    ? join(process.resourcesPath, "startup")
    : resolve(__dirname, "../../.branding/resources/startup");

  const skipDevVideo = !app.isPackaged && process.env.PIORA_DEV_SKIP_STARTUP_VIDEO === "1";
  const loadMedia = deps.loadMedia ?? loadStartupMedia;
  const media = skipDevVideo ? {} : loadMedia(mediaDirectory, true, true);
  const minPlayMs = deps.minPlayMs ?? (media.video ? STARTUP_MINIMUM_PLAY_MS : 900);
  const postLoadWaitMs = deps.postLoadWaitMs ?? STARTUP_POST_LOAD_RENDER_WAIT_MS;
  const fadeOutMs = deps.fadeOutMs ?? STARTUP_FADE_OUT_MS;
  const mediaTimeoutMs = deps.mediaTimeoutMs ?? STARTUP_MEDIA_TIMEOUT_MS;

  let overlayView: WebContentsView;
  try {
    overlayView = deps.createView
      ? deps.createView()
      : new WebContentsView({
          webPreferences: {
            preload: join(__dirname, "preload.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        });
    if (typeof overlayView.setBackgroundColor === "function") {
      overlayView.setBackgroundColor("#00000000");
    }
    window.contentView.addChildView(overlayView);
  } catch (error) {
    log.warn("Unable to create parallel startup overlay; continuing directly to main window", error);
    return {
      window,
      usesOverlay: false,
      ready: Promise.resolve(Date.now()),
      finished: Promise.resolve(),
      finish() {},
      ensureVisible() {
        if (window.isDestroyed()) return;
        if (initialState.maximized) window.maximize();
        window.show();
      },
      markAppLoaded() {},
    };
  }

  const overlayWebContents = overlayView.webContents;
  const startupPath = join(app.getPath("userData"), "startup.html");

  let shown = false;
  let appLoaded = false;
  let renderReady = false;
  let minPlayElapsed = minPlayMs <= 0;
  let introEndedOrSkipped = false;
  let releasing = false;
  let released = false;

  let minPlayTimer: ReturnType<typeof setTimeout> | null = null;
  let postLoadTimer: ReturnType<typeof setTimeout> | null = null;
  let showFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;

  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolveDone) => {
    resolveFinished = () => {
      resolveDone();
    };
  });

  const syncOverlayBounds = () => {
    if (released || window.isDestroyed()) return;
    try {
      const bounds = window.getContentBounds();
      overlayView.setBounds({
        x: 0,
        y: 0,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
      });
    } catch {
      // Ignore bounds errors if the window is already tearing down.
    }
  };

  const clearAllTimers = () => {
    for (const timer of [minPlayTimer, postLoadTimer, showFallbackTimer, fadeTimer, masterWatchdog]) {
      if (timer !== null) clearTimeout(timer);
    }
    minPlayTimer = postLoadTimer = showFallbackTimer = fadeTimer = null;
  };

  const detachAndDestroyOverlay = () => {
    if (released) return;
    released = true;
    clearAllTimers();

    if (!window.isDestroyed()) {
      window.removeListener("resize", syncOverlayBounds);
      window.removeListener("maximize", syncOverlayBounds);
      window.removeListener("unmaximize", syncOverlayBounds);
      window.removeListener("enter-full-screen", syncOverlayBounds);
      window.removeListener("leave-full-screen", syncOverlayBounds);
      window.removeListener("closed", onWindowClosed);
      try {
        window.contentView.removeChildView(overlayView);
      } catch (error) {
        log.warn("Unable to remove startup overlay view", error);
      }
    }

    if (!mainWebContents.isDestroyed()) {
      mainWebContents.removeListener("ipc-message", onMainRenderReady);
    }

    if (!overlayWebContents.isDestroyed()) {
      overlayWebContents.removeListener("will-navigate", blockOverlayNavigation);
      overlayWebContents.removeListener("ipc-message", onOverlayContinue);
      overlayWebContents.removeListener("did-finish-load", onOverlayFinishedLoad);
      try {
        overlayWebContents.close();
      } catch {
        // Ignore close errors when the window is shutting down.
      }
    }

    if (!window.isDestroyed() && !mainWebContents.isDestroyed()) {
      try {
        mainWebContents.focus();
      } catch {
        // Focus is best-effort.
      }
    }

    log.info("Startup animation overlay handoff is complete");
    resolveFinished();
  };

  const triggerRelease = (immediate: boolean) => {
    if (releasing || released) return;
    releasing = true;

    if (immediate || fadeOutMs <= 0 || window.isDestroyed() || overlayWebContents.isDestroyed()) {
      detachAndDestroyOverlay();
      return;
    }

    try {
      void overlayWebContents
        .executeJavaScript("document.body?.classList.add('leaving');", true)
        .catch(() => {});
    } catch {
      // Proceed to detach after timer even if fade-out script fails.
    }
    fadeTimer = setTimeout(detachAndDestroyOverlay, fadeOutMs);
    fadeTimer.unref?.();
  };

  const maybeRelease = (immediate = false) => {
    if (releasing || released) return;
    if (!appLoaded) return;
    if (introEndedOrSkipped) {
      triggerRelease(immediate || true);
      return;
    }
    if (renderReady && minPlayElapsed) {
      triggerRelease(false);
    }
  };

  const masterWatchdog = setTimeout(() => {
    log.info("Startup overlay master watchdog elapsed; releasing overlay");
    introEndedOrSkipped = true;
    appLoaded = true;
    triggerRelease(false);
  }, mediaTimeoutMs + postLoadWaitMs);
  masterWatchdog.unref?.();

  const blockOverlayNavigation = (event: Electron.Event) => {
    event.preventDefault();
  };

  const onOverlayContinue = (event: Electron.IpcMainEvent, channel: string) => {
    if (
      channel !== STARTUP_CONTINUE_CHANNEL ||
      overlayWebContents.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== overlayWebContents.mainFrame ||
      !isStartupDocumentUrl(event.senderFrame.url, startupPath)
    ) {
      return;
    }
    introEndedOrSkipped = true;
    if (appLoaded) {
      triggerRelease(true);
    } else if (!overlayWebContents.isDestroyed()) {
      const zh = app.getLocale().toLocaleLowerCase().startsWith("zh");
      const waitingText = JSON.stringify(zh ? "正在进入工作区…" : "Opening workspace…");
      void overlayWebContents
        .executeJavaScript(`{const el=document.querySelector('.status');if(el)el.textContent=${waitingText};}`, true)
        .catch(() => {});
    }
  };

  const onMainRenderReady = (event: Electron.IpcMainEvent, channel: string) => {
    if (
      channel !== STARTUP_RENDER_READY_CHANNEL ||
      mainWebContents.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== mainWebContents.mainFrame
    ) {
      return;
    }
    if (renderReady) return;
    renderReady = true;
    log.info("Renderer reported initial scene ready during startup overlay");
    maybeRelease(false);
  };

  const onWindowClosed = () => {
    detachAndDestroyOverlay();
  };

  window.on("resize", syncOverlayBounds);
  window.on("maximize", syncOverlayBounds);
  window.on("unmaximize", syncOverlayBounds);
  window.on("enter-full-screen", syncOverlayBounds);
  window.on("leave-full-screen", syncOverlayBounds);
  window.once("closed", onWindowClosed);

  overlayWebContents.on("will-navigate", blockOverlayNavigation);
  overlayWebContents.on("ipc-message", onOverlayContinue);
  mainWebContents.on("ipc-message", onMainRenderReady);

  let ensureVisible!: () => void;
  const ready = new Promise<number>((resolveReady) => {
    ensureVisible = () => {
      if (shown || window.isDestroyed()) return;
      shown = true;
      if (showFallbackTimer !== null) {
        clearTimeout(showFallbackTimer);
        showFallbackTimer = null;
      }
      window.removeListener("ready-to-show", ensureVisible);
      syncOverlayBounds();
      if (initialState.maximized) window.maximize();
      window.show();
      syncOverlayBounds();
      const readyAt = Date.now();
      if (!minPlayElapsed && minPlayMs > 0) {
        minPlayTimer = setTimeout(() => {
          minPlayTimer = null;
          minPlayElapsed = true;
          maybeRelease(false);
        }, minPlayMs);
        minPlayTimer.unref?.();
      }
      resolveReady(readyAt);
    };
    window.once("ready-to-show", ensureVisible);
  });

  const onOverlayFinishedLoad = () => {
    syncOverlayBounds();
    ensureVisible();
  };
  overlayWebContents.once("did-finish-load", onOverlayFinishedLoad);
  showFallbackTimer = setTimeout(() => {
    showFallbackTimer = null;
    ensureVisible();
  }, 900);
  showFallbackTimer.unref?.();

  const createDocument = deps.createDocument ?? createStartupDocument;
  const writeFile = deps.writeFile ?? writeFileSync;
  const startupDocument = createDocument({
    chinese: app.getLocale().toLocaleLowerCase().startsWith("zh"),
    version: app.getVersion(),
    updated,
    ...media,
  });

  syncOverlayBounds();
  try {
    writeFile(startupPath, startupDocument, { encoding: "utf8", mode: 0o600 });
    void overlayWebContents.loadFile(startupPath).catch((error) => {
      log.warn("Unable to load startup animation overlay; releasing once app is ready", error);
      introEndedOrSkipped = true;
      ensureVisible();
      maybeRelease(true);
    });
  } catch (error) {
    log.warn("Unable to prepare startup animation overlay; releasing once app is ready", error);
    introEndedOrSkipped = true;
    ensureVisible();
    maybeRelease(true);
  }

  return {
    window,
    usesOverlay: true,
    ready,
    finished,
    ensureVisible,
    finish() {
      introEndedOrSkipped = true;
      appLoaded = true;
      triggerRelease(true);
    },
    markAppLoaded() {
      if (appLoaded || released) return;
      appLoaded = true;
      if (postLoadTimer === null && !releasing) {
        postLoadTimer = setTimeout(() => {
          postLoadTimer = null;
          if (!releasing && !released) {
            log.info("Post-load render wait elapsed; fading out startup overlay");
            introEndedOrSkipped = true;
            triggerRelease(false);
          }
        }, postLoadWaitMs);
        postLoadTimer.unref?.();
      }
      maybeRelease(false);
    },
  };
}
