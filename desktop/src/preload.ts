import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ClipboardBridge, ClipboardChange, ClipboardMutation, ClipboardOperation, ClipboardQuery } from "./clipboard-types.js";
import type { QuickAccessBridge } from "./quick-access-types.js";
import type { VaultBridge } from "./credential-vault-types.js";
import type { HarmonyWindowBridge, HarmonyWindowState, PioraMessageBridge } from "./harmony-window-types.js";
declare const document: { documentElement: { inert: boolean } };

const clipboardCloseHandlers = new Set<() => Promise<void>>();
let clipboardWasInert = false;
ipcRenderer.on("pi:clipboard-v2-prepare-close", async (_event, token: unknown) => {
  if (typeof token !== "string") return;
  clipboardWasInert = document.documentElement.inert;
  document.documentElement.inert = true;
  let ok = true;
  try { await Promise.all([...clipboardCloseHandlers].map(flush => flush())); } catch { ok = false; }
  void ipcRenderer.invoke("pi:clipboard-v2-close-ready", { token, ok }).catch(() => {});
});
ipcRenderer.on("pi:clipboard-v2-cancel-close", () => { document.documentElement.inert = clipboardWasInert; });
const clipboardHistory = Object.freeze({
  reconnect: () => ipcRenderer.invoke("pi:clipboard-v2-reconnect"),
  onBeforeClose: (flush: () => Promise<void>) => { clipboardCloseHandlers.add(flush); return () => { clipboardCloseHandlers.delete(flush); }; },
  setLocale: (locale: "en" | "zh-CN") => ipcRenderer.invoke("pi:clipboard-v2-locale", locale),
  query: (query: ClipboardQuery) => ipcRenderer.invoke("pi:clipboard-v2-query", query),
  cancelQuery: (requestId: number) => ipcRenderer.invoke("pi:clipboard-v2-cancel-query", requestId),
  getDetail: (id: string) => ipcRenderer.invoke("pi:clipboard-v2-detail", id),
  status: () => ipcRenderer.invoke("pi:clipboard-v2-status"),
  subscribe: (listener: (change: ClipboardChange) => void) => {
    let disposed = false;
    const handler = (_event: Electron.IpcRendererEvent, change: ClipboardChange) => { if (!disposed) listener(change); };
    ipcRenderer.on("pi:clipboard-v2-change", handler);
    void ipcRenderer.invoke("pi:clipboard-v2-watch").then(change => { if (!disposed) listener(change); }).catch(() => {});
    return () => { disposed = true; ipcRenderer.removeListener("pi:clipboard-v2-change", handler); void ipcRenderer.invoke("pi:clipboard-v2-unwatch").catch(() => {}); };
  },
  mutate: (mutation: ClipboardMutation) => ipcRenderer.invoke("pi:clipboard-v2-mutate", mutation),
  capture: () => ipcRenderer.invoke("pi:clipboard-v2-capture"),
  copy: (operation: ClipboardOperation) => ipcRenderer.invoke("pi:clipboard-v2-copy", operation),
  paste: (operation: ClipboardOperation) => ipcRenderer.invoke("pi:clipboard-v2-paste", operation),
  prepareDrag: (ids: string[]) => ipcRenderer.invoke("pi:clipboard-v2-prepare-drag", ids),
  startDrag: (ids: string[]) => ipcRenderer.send("pi:clipboard-v2-drag", ids),
  menu: (ids: string[]) => ipcRenderer.invoke("pi:clipboard-v2-menu", ids),
  open: (surface: "quick" | "manager" | "shelf") => ipcRenderer.invoke("pi:clipboard-v2-open", surface),
  hide: () => ipcRenderer.invoke("pi:clipboard-v2-hide"),
  saveAs: (id: string) => ipcRenderer.invoke("pi:clipboard-v2-save", id),
  exportArchive: () => ipcRenderer.invoke("pi:clipboard-v2-export"),
  importArchive: () => ipcRenderer.invoke("pi:clipboard-v2-import"),
  revealFile: (id: string, index: number) => ipcRenderer.invoke("pi:clipboard-v2-reveal", { id, index }),
  openLink: (id: string) => ipcRenderer.invoke("pi:clipboard-v2-open-link", id),
  asset: (id: string, thumbnail = false) => ipcRenderer.invoke("pi:clipboard-v2-asset", { id, thumbnail }),
} satisfies ClipboardBridge);

let lastNotificationRequest = 0;
const runtime = Object.freeze({
  vault: Object.freeze({ request: input => ipcRenderer.invoke("pi:credential-vault", input) } satisfies VaultBridge),
  dshPet: Object.freeze({
    status: () => ipcRenderer.invoke("pi:dsh-pet-status"),
    action: (action: import("./dsh-pet-types.js").DshPetAction) => ipcRenderer.invoke("pi:dsh-pet-action", action),
    preferences: (value: { autoStart?: boolean; syncTasks?: boolean }) => ipcRenderer.invoke("pi:dsh-pet-preferences", value),
  }),
  desktopExtensions: Object.freeze({
    list: () => ipcRenderer.invoke("pi:desktop-extension-list"),
    action: (id, action) => ipcRenderer.invoke("pi:desktop-extension-action", id, action),
    preferences: (id, value) => ipcRenderer.invoke("pi:desktop-extension-preferences", id, value),
  } satisfies import("./desktop-extension-registry.js").DesktopExtensionsBridge),
  harmonyMirror: Object.freeze({
    open: serial => ipcRenderer.invoke("pi:harmony-window-open", serial),
    focus: () => ipcRenderer.invoke("pi:harmony-window-focus"),
    close: () => ipcRenderer.invoke("pi:harmony-window-close"),
    setPresentation: value => ipcRenderer.invoke("pi:harmony-window-presentation", value),
    selectDevice: serial => ipcRenderer.invoke("pi:harmony-window-select", serial),
    setScale: scale => ipcRenderer.invoke("pi:harmony-window-scale", scale),
    setAlwaysOnTop: value => ipcRenderer.invoke("pi:harmony-window-top", value),
    getState: () => ipcRenderer.invoke("pi:harmony-window-state"),
    reportFrame: frame => ipcRenderer.invoke("pi:harmony-window-frame", frame),
    showMenu: () => ipcRenderer.invoke("pi:harmony-window-menu"),
    openWorkbench: () => ipcRenderer.invoke("pi:harmony-window-workbench"),
    onStateChange: listener => { const handler = (_event: Electron.IpcRendererEvent, state: HarmonyWindowState) => listener(state); ipcRenderer.on("pi:harmony-window-state", handler); return () => ipcRenderer.removeListener("pi:harmony-window-state", handler); },
    onCommand: listener => { const handler = (_event: Electron.IpcRendererEvent, command: "screenshot" | "record" | "reconnect" | "details") => listener(command); ipcRenderer.on("pi:harmony-window-command", handler); return () => ipcRenderer.removeListener("pi:harmony-window-command", handler); },
  } satisfies HarmonyWindowBridge),
  messages: Object.freeze({
    show: message => ipcRenderer.invoke("pi:message-show", message),
    get: () => ipcRenderer.invoke("pi:message-get"),
    finish: action => ipcRenderer.invoke("pi:message-finish", action),
  } satisfies PioraMessageBridge),
  finishStartupIntro(reason?: "ended"): void { ipcRenderer.send("pi:startup-continue", reason); },
  notifyStartupRenderReady(): void { ipcRenderer.send("pi:startup-render-ready"); },
  restartForDataImport(): Promise<boolean> { return ipcRenderer.invoke("pi:restart-for-data-import") as Promise<boolean>; },
  platform: process.platform,
  versions: Object.freeze({
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  }),
  notifyCompletion(taskTitle?: string, sessionId?: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:completion-notification", { taskTitle, sessionId }) as Promise<boolean>;
  },
  notifyAutomation(taskTitle: string, status: "succeeded" | "failed" | "interrupted", sessionId?: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:completion-notification", { taskTitle, status, sessionId }) as Promise<boolean>;
  },
  notifyUserInput(taskTitle?: string, sessionId?: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:completion-notification", { taskTitle, kind: "user-input", sessionId }) as Promise<boolean>;
  },
  onNotificationSession(listener: (sessionId: string) => void) {
    const signal = (value: number | "ready") => {
      void ipcRenderer.invoke("pi:notification-session-listener", value).catch(() => {});
    };
    const handler = (_event: Electron.IpcRendererEvent, sessionId: unknown, serial?: number) => {
      if (typeof sessionId !== "string" || !sessionId || sessionId.length > 512 || /[\u0000-\u001f\u007f-\u009f]/.test(sessionId)) return;
      if (serial === undefined) { listener(sessionId); return; }
      if (!Number.isSafeInteger(serial) || serial <= 0) return;
      if (serial > lastNotificationRequest) {
        listener(sessionId);
        lastNotificationRequest = serial;
      }
      signal(serial);
    };
    ipcRenderer.on("pi:notification-session", handler);
    signal("ready");
    const heartbeat = setInterval(() => signal("ready"), 15_000);
    return () => {
      clearInterval(heartbeat);
      ipcRenderer.removeListener("pi:notification-session", handler);
    };
  },
  openMenu(menu: "file" | "edit" | "view" | "help", x: number, y: number): Promise<boolean> {
    return ipcRenderer.invoke("pi:open-application-menu", menu, x, y) as Promise<boolean>;
  },
  setMenuLocale(locale: "en" | "zh-CN"): Promise<boolean> {
    return ipcRenderer.invoke("pi:set-application-menu-locale", locale) as Promise<boolean>;
  },
  getUpdateState() {
    return ipcRenderer.invoke("pi:update-state-get");
  },
  getUpdateSchedule() { return ipcRenderer.invoke("pi:update-schedule-get"); },
  setUpdateSchedule(input: { enabled: boolean; time: string }) { return ipcRenderer.invoke("pi:update-schedule-set", input); },
  setUpdateBlocker(key: string, blocked: boolean) { return ipcRenderer.invoke("pi:update-blocker", key, blocked); },
  checkForUpdates() {
    return ipcRenderer.invoke("pi:update-check");
  },
  downloadUpdate() {
    return ipcRenderer.invoke("pi:update-download");
  },
  installUpdate() {
    return ipcRenderer.invoke("pi:update-install");
  },
  onUpdateState(listener: (state: unknown) => void) {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state);
    ipcRenderer.on("pi:update-state", handler);
    return () => ipcRenderer.removeListener("pi:update-state", handler);
  },
  revealPath(filePath: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:reveal-path", filePath) as Promise<boolean>;
  },
  openPath(filePath: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:open-path", filePath) as Promise<boolean>;
  },
  files: Object.freeze({
    // Only File objects provided by Chromium can reveal a path. Constructed
    // browser Files return "" and use the server's byte-preserving upload.
    getPathForFile: (file: Parameters<typeof webUtils.getPathForFile>[0]): string => webUtils.getPathForFile(file),
  }),
  clipboard: Object.freeze({
    historyV2: clipboardHistory,
    readText: (): Promise<string> => ipcRenderer.invoke("pi:clipboard-read", false),
    writeText: (text: string): Promise<void> => ipcRenderer.invoke("pi:clipboard-write", text, false),
    readImage: (): Promise<string | null> => ipcRenderer.invoke("pi:clipboard-read", true),
    writeImage: (data: string | Uint8Array): Promise<void> => ipcRenderer.invoke("pi:clipboard-write", data, true),
    copyHarmonyMedia: (media: { kind: "screenshot" | "recording"; path: string }): Promise<void> => ipcRenderer.invoke("pi:harmony-media-copy", media),
  }),
  launcher: Object.freeze({
    list: (refresh = false) => ipcRenderer.invoke("pi:launcher-list", refresh),
    open: (id: string): Promise<void> => ipcRenderer.invoke("pi:launcher-open", id),
  }),
  quickAccess: Object.freeze({
    list: () => ipcRenderer.invoke("pi:quick-access-list"),
    mutate: mutation => ipcRenderer.invoke("pi:quick-access-mutate", mutation),
    pick: kind => ipcRenderer.invoke("pi:quick-access-pick", kind),
    open: (id, action = "open") => ipcRenderer.invoke("pi:quick-access-open", id, action),
    subscribe: listener => {
      const handler = () => listener();
      ipcRenderer.on("pi:quick-access-change", handler);
      return () => ipcRenderer.removeListener("pi:quick-access-change", handler);
    },
  } satisfies QuickAccessBridge),
  selectDirectory(): Promise<string | null> {
    return ipcRenderer.invoke("pi:directory-picker") as Promise<string | null>;
  },
  selectSpeechPackDirectory(defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke("pi:speech-pack-directory-picker", defaultPath) as Promise<string | null>;
  },
  getAgentDataDirectory() {
    return ipcRenderer.invoke("pi:agent-data-directory-get");
  },
  setRuntimeLog(input: import("./logger.js").LogSettings) {
    return ipcRenderer.invoke("pi:runtime-log-set", input);
  },
  getRuntimeLog() {
    return ipcRenderer.invoke("pi:runtime-log-get");
  },
  selectAgentDataDirectory(defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke("pi:agent-data-directory-picker", defaultPath) as Promise<string | null>;
  },
  applyAgentDataDirectory(input: { directory: string; migrate: boolean }) {
    return ipcRenderer.invoke("pi:agent-data-directory-apply", input);
  },
  setCompanionWindowVisible(visible: boolean): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-window-visible", visible) as Promise<boolean>;
  },
  setCompanionWindowAlwaysOnTop(alwaysOnTop: boolean): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-window-always-on-top", alwaysOnTop) as Promise<boolean>;
  },
  setCompanionWindowExpanded(expanded: boolean): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-window-expanded", expanded) as Promise<boolean>;
  },
  moveCompanionWindow(input: {
    kind: "walk" | "stop" | "drag-start" | "drag-move" | "drag-keepalive" | "drag-end";
    direction?: "left" | "right";
    pattern?: "line" | "arc" | "orbit";
    angleRadians?: number;
    curvature?: number;
    clockwise?: boolean;
    distance?: number;
    durationMs?: number;
    screenX?: number;
    screenY?: number;
  }): Promise<{ ok: boolean; direction?: "left" | "right"; durationMs?: number }> {
    return ipcRenderer.invoke("pi:companion-window-motion", input) as Promise<{
      ok: boolean;
      direction?: "left" | "right";
      durationMs?: number;
    }>;
  },
  onCompanionMotion(listener: (state: { moving: boolean; direction: "left" | "right" | null; dragEnded?: boolean }) => void) {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (!state || typeof state !== "object") return;
      const candidate = state as { moving?: unknown; direction?: unknown; dragEnded?: unknown };
      if (typeof candidate.moving !== "boolean") return;
      if (candidate.direction !== null && candidate.direction !== "left" && candidate.direction !== "right") return;
      listener({
        moving: candidate.moving,
        direction: candidate.direction,
        ...(candidate.dragEnded === true ? { dragEnded: true } : {}),
      });
    };
    ipcRenderer.on("pi:companion-motion-state", handler);
    return () => ipcRenderer.removeListener("pi:companion-motion-state", handler);
  },
  setCompanionMovementArea(area: "screen" | "bottom-right"): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-movement-area", area) as Promise<boolean>;
  },
  resizeCompanion(kind: "start" | "move" | "end", corner?: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-resize", kind, corner) as Promise<boolean>;
  },
  setCompanionHitTest(region: { x: number; y: number; width: number; height: number } | null): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-hit-test", region) as Promise<boolean>;
  },
  companionAction(action: "focus-main" | "open-settings" | "open-panel" | "hide" | "open-session", sessionId?: string): Promise<boolean> {
    return ipcRenderer.invoke("pi:companion-window-action", action, sessionId) as Promise<boolean>;
  },
  getAutoLaunchState() {
    return ipcRenderer.invoke("pi:auto-launch-get");
  },
  setAutoLaunchEnabled(enabled: boolean) {
    return ipcRenderer.invoke("pi:auto-launch-set", enabled);
  },
  setGlobalShortcut(enabled: boolean): Promise<boolean> {
    return ipcRenderer.invoke("pi:set-global-shortcut", enabled) as Promise<boolean>;
  },
  setNetworkProxy(settings: { mode: "system" | "manual" | "direct"; proxyUrl: string; bypass: string }): Promise<boolean> {
    return ipcRenderer.invoke("pi:set-network-proxy", settings) as Promise<boolean>;
  },
  selectHarmonyRuntimePath(kind: "sdk" | "hdc"): Promise<string | null> {
    return ipcRenderer.invoke("pi:harmony-runtime-picker", kind) as Promise<string | null>;
  },
  browser: Object.freeze({
    tools(command: string, input: unknown) { return ipcRenderer.invoke("pi:browser-tools", command, input); },
    onToolsEvent(listener: (event: unknown) => void) {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => listener(data);
      ipcRenderer.on("pi:browser-tools-event", handler);
      return () => ipcRenderer.removeListener("pi:browser-tools-event", handler);
    },
    getState() {
      return ipcRenderer.invoke("pi:browser-get-state");
    },
    action(input: unknown) {
      return ipcRenderer.invoke("pi:browser-action", input);
    },
    setViewport(bounds: { x: number; y: number; width: number; height: number }, visible: boolean) {
      return ipcRenderer.invoke("pi:browser-viewport", bounds, visible) as Promise<boolean>;
    },
    getPreferences() { return ipcRenderer.invoke("pi:browser-preferences"); },
    getTabPolicy() { return ipcRenderer.invoke("pi:browser-preferences", { action: "get_tabs" }); },
    setTabPolicy(tabs: unknown) { return ipcRenderer.invoke("pi:browser-preferences", { action: "set_tabs", tabs }); },
    setPreferences(input: { directory: string; askEachTime: boolean }) { return ipcRenderer.invoke("pi:browser-preferences", input); },
    importChromeBookmarks() {
      return ipcRenderer.invoke("pi:browser-import-chrome-bookmarks");
    },
    showBookmarkMenu(nodes: unknown, position: { x: number; y: number }): Promise<string | null> {
      return ipcRenderer.invoke("pi:browser-bookmark-menu", nodes, position);
    },
    onState(listener: (state: unknown) => void) {
      const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state);
      ipcRenderer.on("pi:browser-state", handler);
      return () => ipcRenderer.removeListener("pi:browser-state", handler);
    },
    onDownload(listener: (download: unknown) => void) {
      const handler = (_event: Electron.IpcRendererEvent, download: unknown) => listener(download);
      ipcRenderer.on("pi:browser-download", handler);
      return () => ipcRenderer.removeListener("pi:browser-download", handler);
    },
    getAgentBackend() {
      return ipcRenderer.invoke("pi:browser-get-agent-backend") as Promise<"desktop" | "playwright">;
    },
    onAgentBackend(listener: (backend: "desktop" | "playwright") => void) {
      const handler = (_event: Electron.IpcRendererEvent, backend: unknown) => {
        if (backend === "desktop" || backend === "playwright") listener(backend);
      };
      ipcRenderer.on("pi:browser-agent-backend", handler);
      return () => ipcRenderer.removeListener("pi:browser-agent-backend", handler);
    },
    onAgentActivity(listener: (activity: { sessionId: string; tabId: string | null; operating: boolean; recovering?: boolean; waiting?: boolean; reason?: string; purpose?: "login" | "confirmation" }) => void) {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (!payload || typeof payload !== "object") return;
        const candidate = payload as { sessionId?: unknown; tabId?: unknown; operating?: unknown; recovering?: unknown; waiting?: unknown; reason?: unknown; purpose?: unknown };
        if (typeof candidate.sessionId !== "string") return;
        if (candidate.tabId !== null && typeof candidate.tabId !== "string") return;
        if (typeof candidate.operating !== "boolean") return;
        const waiting = candidate.waiting === true;
        const reason = typeof candidate.reason === "string" ? candidate.reason : undefined;
        listener({
          sessionId: candidate.sessionId,
          tabId: typeof candidate.tabId === "string" ? candidate.tabId : null,
          operating: candidate.operating,
          recovering: candidate.recovering === true,
          waiting,
          ...(waiting && reason !== undefined ? { reason } : {}),
          ...(waiting && (candidate.purpose === "login" || candidate.purpose === "confirmation") ? { purpose: candidate.purpose } : {}),
        });
      };
      ipcRenderer.on("pi:browser-agent-activity", handler);
      return () => ipcRenderer.removeListener("pi:browser-agent-activity", handler);
    },
  }),
  onMenuAction(listener: (action: string) => void) {
    const handler = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action === "string") listener(action);
    };
    ipcRenderer.on("pi:menu-action", handler);
    return () => ipcRenderer.removeListener("pi:menu-action", handler);
  },
  setKeyboardShortcuts(bindings: Record<string, string | null>): Promise<boolean> {
    return ipcRenderer.invoke("pi:set-keyboard-shortcuts", bindings) as Promise<boolean>;
  },

});

// Keep the bridge intentionally small. Pi, filesystem, process execution, and
// credentials remain exclusively in the standalone server process.
contextBridge.exposeInMainWorld("piDesktop", runtime);
