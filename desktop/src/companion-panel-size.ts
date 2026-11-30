import type { BrowserWindow } from "electron";
import { readCompanionPanelSize, writeCompanionPanelSize, type CompanionPanelSize } from "./desktop-state.js";
import type { Logger } from "./logger.js";

export function companionPanelSizeOptions(userDataDirectory: string, workArea: CompanionPanelSize, logger: Logger) {
  const saved = readCompanionPanelSize(userDataDirectory, logger);
  const minWidth = Math.min(390, workArea.width);
  const minHeight = Math.min(520, workArea.height);
  const width = saved?.width ?? 430;
  const height = saved?.height ?? Math.min(680, workArea.height - 40);
  return {
    width: Math.min(workArea.width, Math.max(minWidth, width)),
    height: Math.min(workArea.height, Math.max(minHeight, height)),
    minWidth,
    minHeight,
  };
}

export function trackCompanionPanelSize(window: BrowserWindow, userDataDirectory: string, logger: Logger): void {
  let lastSize: CompanionPanelSize = window.getNormalBounds();
  let timer: NodeJS.Timeout | undefined;
  const persist = () => {
    clearTimeout(timer);
    timer = undefined;
    if (window.isDestroyed()) return;
    const { width, height } = window.getNormalBounds();
    if (lastSize.width === width && lastSize.height === height) return;
    const size = { width, height };
    if (writeCompanionPanelSize(userDataDirectory, size, logger)) lastSize = size;
  };
  window.on("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(persist, 180);
  });
  window.on("hide", persist);
  window.on("close", persist);
  window.once("closed", () => clearTimeout(timer));
}
