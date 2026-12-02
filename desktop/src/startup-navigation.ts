import type { BrowserWindow } from "electron";
import type { Logger } from "./logger.js";

export type StartupNavigationTargetWindow = Pick<BrowserWindow, "isDestroyed" | "loadURL"> & {
  webContents: Pick<BrowserWindow["webContents"], "isDestroyed" | "isLoading" | "stop">;
};

export function isStartupNavigationAbortedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errno?: unknown; message?: unknown };
  if (candidate.code === "ERR_ABORTED" || candidate.errno === -3) return true;
  return typeof candidate.message === "string" && candidate.message.includes("ERR_ABORTED");
}

function stopInFlightNavigation(window: StartupNavigationTargetWindow, log: Logger): boolean {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
  if (!window.webContents.isLoading()) return false;
  try {
    window.webContents.stop();
    return true;
  } catch (error) {
    log.warn("Unable to stop in-flight startup navigation; continuing to the application", error);
    return false;
  }
}

/**
 * Transitions the startup window directly to the application URL without an
 * intermediate about:blank navigation. If an old startup main-frame event
 * aborts the first attempt with ERR_ABORTED (-3), retries the same target once.
 */
export async function navigateToApplicationUrl(
  window: StartupNavigationTargetWindow,
  url: URL,
  log: Logger,
): Promise<void> {
  const targetUrl = url.toString();
  if (stopInFlightNavigation(window, log)) {
    await new Promise<void>(resolveTurn => setImmediate(resolveTurn));
  }
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error("Application window closed during startup handoff");
  }

  try {
    await window.loadURL(targetUrl);
  } catch (error) {
    if (window.isDestroyed() || window.webContents.isDestroyed() || !isStartupNavigationAbortedError(error)) {
      throw error;
    }
    log.warn("Application navigation was aborted during startup handoff; retrying once", {
      targetUrl,
      error: error instanceof Error ? error.message : String(error),
    });
    stopInFlightNavigation(window, log);
    await new Promise<void>(resolveTurn => setImmediate(resolveTurn));
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      throw error;
    }
    await window.loadURL(targetUrl);
  }
}
