import { readCompanionScale, writeCompanionScale } from "./desktop-state.js";
import { DshMemeManager } from "./dsh-meme-manager.js";
import { DesktopExtensionRegistry } from "./desktop-extension-registry.js";
import type { DesktopAnalytics } from "./analytics-desktop.mjs" with { "resolution-mode": "import" };
let desktopAnalytics: DesktopAnalytics | undefined;
import { memeNetwork } from "./dsh-meme-install.js";
import { randomBytes } from "node:crypto";
import { preparePetRoot } from "./dsh-pet-paths.js";
import { petNetwork, type PetProxySettings } from "./dsh-pet-network.js";
import { DshPetManager } from "./dsh-pet-manager.js";
import { createSmokeSessionProbe } from "./smoke-session-probe.js";
import { SystemLauncher } from "./system-launcher";
import { registerQuickAccessHandlers } from "./quick-access-ipc.js";
import { recoverBackgroundLogin, cancelBackgroundLogin } from "./background-login.js";
import { registerVaultHandlers } from "./credential-vault-ipc.js";
import { ClipboardController, ClipboardDraftFlushError } from "./clipboard-controller.js";
import { validateClipboardPng } from "./clipboard-png.js";
import { copyHarmonyMedia } from "./harmony-media-clipboard.js";
import { HarmonyWindows } from "./harmony-windows.js";
import { pathToFileURL } from "node:url";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { waitForDevelopmentPageAssets } from "./development-readiness.js";
import { release as osRelease } from "node:os";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  protocol,
  screen,
  safeStorage,
  session as electronSession,
  shell,
  globalShortcut,
  Tray,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type ProxyConfig,
  type Session,
} from "electron";
import { autoUpdater } from "electron-updater";
import { prepareScheduledInstaller, readScheduledFailure } from "./scheduled-installer.js";
import { DEFAULT_UPDATE_SCHEDULE, localUpdateDay, ScheduledDesktopUpdater, parseUpdateSchedule, type UpdateSchedule } from "./update-schedule.js";
import { readUpdateSchedule, writeUpdateSchedule } from "./desktop-state.js";
import { writeLastLaunchedVersion } from "./desktop-state.js";
import { createParallelStartupWindow } from "./startup-overlay.js";
import { STARTUP_SHELL_BACKGROUND } from "./startup-scene.js";
import { navigateToApplicationUrl } from "./startup-navigation.js";
import { SessionNavigation } from "./session-navigation.js";
import {
  companionFacingDirection,
  companionMotionPoint,
  dragCompanionBounds,
  planCompanionMotion,
  type CompanionMotionDirection,
  type CompanionMotionPattern,
} from "./companion-motion.js";
import {
  readCompanionWindowPosition,
  readMainWindowState,
  readPiAgentDirectory,
  readPreferredServerPort,
  runtimeProfileDataDirectory,
  writeCompanionWindowPosition,
  writeMainWindowState,
  writePreferredServerPort,
  writePiAgentDirectory,
  type RuntimeProfile,
} from "./desktop-state.js";
import {
  AgentDataDirectoryError,
  preflightAgentDataDirectoryChange,
  prepareAgentDataDirectoryChange,
  validateAgentDataDirectory,
} from "./agent-data-directory.js";
import { DesktopBrowserManager } from "./browser-manager.js";
import { BROWSER_PARTITION } from "./browser/profiles.js";
import { createBrowserAgentControl, type BrowserAgentHost } from "./browser-agent-control.js";
import { BRIDGE_UNAVAILABLE_ERROR } from "./browser-agent-logic.js";
import { FileLogger, type Logger } from "./logger.js";
import { runOptionalStartupTask } from "./startup-tasks.js";
import { ensurePortableDesktopShortcut, type PortableShortcutResult } from "./portable-shortcut.js";
import { StandaloneServer, type ServerExit } from "./server-supervisor.js";
import { fitBoundsToVisibleDisplays } from "./window-bounds.js";
import { protectTransparentCompanion } from "./transparent-companion.js";
import { guardCompanionWindow } from "./companion-window-guard.js";
import { companionPanelSizeOptions, trackCompanionPanelSize } from "./companion-panel-size.js";
import { companionDragLeavesArea, companionMovementArea, isCompanionInsideArea, nativeCompanionPoint, validCompanionRectangle } from "./companion-motion.js";
import {
  DesktopUpdateController,
  type DesktopUpdateState,
} from "./app-updater.js";
import { configuredUpdateFeed } from "./update-source.js";
import { validateBrandUpdateInfo } from "./update-brand-validation.js";
import { preparePreviewUpdateFeed } from "./update-release-selector.js";
import { APP_BRAND, APP_DISPLAY_NAME, brandText } from "./branding.js";
import {
  isDesktopApplicationTransportUrl,
  resolveDesktopDevelopmentRuntime,
} from "./development-runtime.js";
import {
  DEFAULT_DESKTOP_SHORTCUT_BINDINGS,
  parseDesktopShortcutBindings,
  toElectronAccelerator,
  type DesktopShortcutBindings,
  type DesktopShortcutId,
} from "./keyboard-shortcuts.js";
import { withSymbolicMenuShortcuts } from "./menu-shortcuts.js";
import {
  readDesktopAutoLaunchState,
  resolveDesktopLoginItemOptions,
  updateDesktopAutoLaunchState,
  type DesktopAutoLaunchState,
  type DesktopLoginItemController,
} from "./auto-launch.js";

const DESKTOP_PARTITION = "persist:piora";
protocol.registerSchemesAsPrivileged([{ scheme: "piora-clipboard", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const DESKTOP_TOKEN_HEADER = "X-Pi-Desktop-Token";
const COMPLETION_NOTIFICATION_CHANNEL = "pi:completion-notification";
const NOTIFICATION_SESSION_CHANNEL = "pi:notification-session";
const APPLICATION_MENU_CHANNEL = "pi:open-application-menu";
const APPLICATION_MENU_LOCALE_CHANNEL = "pi:set-application-menu-locale";
const REVEAL_PATH_CHANNEL = "pi:reveal-path";
const OPEN_PATH_CHANNEL = "pi:open-path";
const DIRECTORY_PICKER_CHANNEL = "pi:directory-picker";
const SPEECH_PACK_DIRECTORY_PICKER_CHANNEL = "pi:speech-pack-directory-picker";
const AGENT_DATA_DIRECTORY_GET_CHANNEL = "pi:agent-data-directory-get";
const AGENT_DATA_DIRECTORY_PICKER_CHANNEL = "pi:agent-data-directory-picker";
const AGENT_DATA_DIRECTORY_APPLY_CHANNEL = "pi:agent-data-directory-apply";
const COMPANION_VISIBILITY_CHANNEL = "pi:companion-window-visible";
const COMPANION_ALWAYS_ON_TOP_CHANNEL = "pi:companion-window-always-on-top";
const COMPANION_ACTION_CHANNEL = "pi:companion-window-action";
const COMPANION_LAYOUT_CHANNEL = "pi:companion-window-expanded";
const COMPANION_MOTION_CHANNEL = "pi:companion-window-motion";
const COMPANION_MOTION_STATE_CHANNEL = "pi:companion-motion-state";
const COMPANION_HIT_TEST_CHANNEL = "pi:companion-hit-test";
const GLOBAL_SHORTCUT_CHANNEL = "pi:set-global-shortcut";
const AUTO_LAUNCH_GET_CHANNEL = "pi:auto-launch-get";
const AUTO_LAUNCH_SET_CHANNEL = "pi:auto-launch-set";
const KEYBOARD_SHORTCUTS_CHANNEL = "pi:set-keyboard-shortcuts";
const NETWORK_PROXY_CHANNEL = "pi:set-network-proxy";
const HARMONY_RUNTIME_PICKER_CHANNEL = "pi:harmony-runtime-picker";
const DESKTOP_UPDATE_STATE_GET_CHANNEL = "pi:update-state-get";
const DESKTOP_UPDATE_STATE_CHANNEL = "pi:update-state";
const DESKTOP_UPDATE_CHECK_CHANNEL = "pi:update-check";
const DESKTOP_UPDATE_DOWNLOAD_CHANNEL = "pi:update-download";
const DESKTOP_UPDATE_INSTALL_CHANNEL = "pi:update-install";
const DESKTOP_TITLE_BAR_HEIGHT = 36;
const COMPANION_COMPACT_WIDTH = 156;
const COMPANION_COMPACT_HEIGHT = 184;
const COMPANION_BUBBLE_WIDTH = 300;
const COMPANION_BUBBLE_HEIGHT = 128;
const MAX_NOTIFICATION_TASK_TITLE_LENGTH = 80;
const MAX_NOTIFICATION_SESSION_ID_LENGTH = 512;
const MAX_RENDERER_CONSOLE_MESSAGE_LENGTH = 8_192;
const PORTABLE_SMOKE_TEST = process.env.PIORA_SMOKE_TEST === "1"
  || process.argv.includes("--smoke-test");
const DESKTOP_UI_TEST = process.env.PIORA_COMPANION_UI_TEST === "1";
const VERIFY_SMOKE_SINGLE_INSTANCE = PORTABLE_SMOKE_TEST && process.env.PIORA_SMOKE_VERIFY_SINGLE_INSTANCE === "1";
const PI_AGENT_DIRECTORY_ENV = "PI_CODING_AGENT_DIR";
const desktopDevelopmentRuntime = resolveDesktopDevelopmentRuntime();
const DESKTOP_DISPLAY_NAME = desktopDevelopmentRuntime ? `${APP_DISPLAY_NAME} Dev` : APP_DISPLAY_NAME;

const requestedSmokeUserData = process.env.PIORA_SMOKE_USER_DATA?.trim();
const requestedCompanionUiTestUserData = DESKTOP_UI_TEST
  ? process.env.PIORA_COMPANION_UI_TEST_USER_DATA?.trim()
  : undefined;
if (desktopDevelopmentRuntime) {
  const requestedDevUserData = process.env.PIORA_DESKTOP_DEV_USER_DATA?.trim();
  app.setPath("userData", requestedDevUserData
    ? resolve(requestedDevUserData)
    : join(app.getPath("appData"), "Piora Dev"));
} else if (PORTABLE_SMOKE_TEST && requestedSmokeUserData) {
  app.setPath("userData", resolve(requestedSmokeUserData));
} else if (requestedCompanionUiTestUserData) {
  // Packaged companion E2E checks run beside an already-open user instance.
  // An explicit test-only profile keeps the instance lock, state, and storage
  // completely isolated from the user's real Piora data.
  app.setPath("userData", resolve(requestedCompanionUiTestUserData));
} else {
  // The on-disk profile directory follows the product name (Piora). It is set
  // explicitly so it stays stable and independent of Electron's derived app name.
  app.setPath("userData", join(app.getPath("appData"), "Piora"));
}

let mainWindow: BrowserWindow | null = null;
const sessionNavigation = new SessionNavigation((id, serial) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(NOTIFICATION_SESSION_CHANNEL, id, serial);
  }
});
let dshPetProxy: PetProxySettings | undefined;
const desktopExtensions = new DesktopExtensionRegistry();
let dshMeme: DshMemeManager | undefined;
let dshMemePanel: BrowserWindow | undefined;
let dshPetSettings: BrowserWindow | undefined;
let harmonyWindows: HarmonyWindows | undefined;
let companionScale = 1;
let companionMovementAreaMode: "screen" | "bottom-right" = "screen";
let companionResize: { corner: string; point: Electron.Point; bounds: Electron.Rectangle } | undefined;
let companionWindow: BrowserWindow | null = null;
let companionBubbleWindow: BrowserWindow | null = null;
let companionPanelWindow: BrowserWindow | null = null;
let clipboardController: ClipboardController | undefined;
let logger: FileLogger | undefined = new FileLogger(app.getPath("userData"));
let startupStage = "initializing-desktop";
const desktopStartedAt = Date.now();
function recordStartupStage(stage: string): void {
  startupStage = stage;
  logger?.info("Desktop startup stage", { stage, elapsedMs: Date.now() - desktopStartedAt });
}
logger.info("Desktop process initialized", {
  appVersion: app.getVersion(), electronVersion: process.versions.electron,
  platform: process.platform, arch: process.arch, osRelease: osRelease(),
  pid: process.pid, packaged: app.isPackaged, executable: process.execPath,
  userData: app.getPath("userData"), logPath: logger.filePath,
});
// Observe fatal errors without swallowing them or changing Node's exit policy.
process.on("uncaughtExceptionMonitor", (error, origin) => logger?.error("Uncaught desktop exception", { stage: startupStage, origin, error }));
process.on("exit", code => logger?.info("Desktop process exiting", { code, stage: startupStage }));
app.on("child-process-gone", (_event, details) => logger?.error("Desktop child process exited", { stage: startupStage, ...details }));
let server: StandaloneServer | undefined;
let serverUrl: URL | undefined;
let shutdownPromise: Promise<void> | undefined;
let desktopUpdateInstallPromise: Promise<boolean> | undefined;
let shutdownComplete = false;
let restartRequested = false;
let restartConfirmationPending = false;
let applicationMenu: Menu | null = null;
let applicationMenuLocale: "en" | "zh-CN" | undefined;
let keyboardShortcutBindings: DesktopShortcutBindings = { ...DEFAULT_DESKTOP_SHORTCUT_BINDINGS };
let companionPanelShortcutAccelerator: string | undefined;
let companionPanelKeepVisibleUntilClose = false;
let companionPanelNativeDialogDepth = 0;
let companionMoveTimer: NodeJS.Timeout | undefined;
let companionMotionTimer: NodeJS.Timeout | undefined;
let companionMotionRevision = 0;
let companionWindowGuard: ReturnType<typeof guardCompanionWindow> | undefined;
let companionBubbleGuard: ReturnType<typeof guardCompanionWindow> | undefined;
let companionLastAutonomousMotionAt = 0;
let companionDragState: {
  pointerStart: { x: number; y: number };
  startingBounds: Electron.Rectangle;
  workArea: Electron.Rectangle;
} | undefined;
let companionShouldBeVisible = false;
let companionAlwaysOnTop = true;
let mainWindowStateTimer: NodeJS.Timeout | undefined;
let tray: Tray | null = null;
let trayPollTimer: NodeJS.Timeout | undefined;
let applicationToken: string | undefined;
let runningTaskCount = 0;
let quitRequested = false;
let serverEntryPath: string | undefined;
let serverHostEntryPath: string | undefined;
let piAgentDirectoryPath: string | undefined;
let desktopBrowserManager: DesktopBrowserManager | undefined;
let desktopUpdateController: DesktopUpdateController | undefined;
let updateSchedule: UpdateSchedule = { ...DEFAULT_UPDATE_SCHEDULE };
let scheduledUpdateTimer: NodeJS.Timeout | undefined;
const updateBlockers = new Set<string>();
let desktopUpdateState: DesktopUpdateState = {
  status: "unsupported",
  currentVersion: app.getVersion(),
  audience: "preview",
};
let automaticUpdateCheckTimer: NodeJS.Timeout | undefined;

function attachDesktopBrowserManager(window: BrowserWindow, log: Logger): void {
  void desktopBrowserManager?.flushStorage().catch((error) => log.warn("Unable to persist the previous browser session", error));
  desktopBrowserManager?.destroy();
  desktopBrowserManager = new DesktopBrowserManager(window, log, isTrustedMainWindowSender, {
    agentDirectory: () => piAgentDirectoryPath,
    ...(dshPetProxy ? { proxy: desktopBrowserProxy(dshPetProxy) } : {}),
  });
  const host: BrowserAgentHost = desktopBrowserManager.createAgentHost();
  desktopBrowserManager.bindAgentControl(createBrowserAgentControl(host));
}

async function handleStandaloneMessage(message: unknown): Promise<unknown> {
  if (!message || typeof message !== "object") return undefined;
  const candidate = message as {
    type?: unknown;
    requestId?: unknown;
    sessionId?: unknown;
    params?: unknown;
    tabId?: unknown;
    action?: unknown;
    value?: unknown;
  };
  if (candidate.type === "pi-desktop:host-pids-request" && typeof candidate.requestId === "string" && /^[a-f0-9-]{36}$/.test(candidate.requestId)) {
    return { type: "pi-desktop:host-pids-response", requestId: candidate.requestId, pids: [process.pid, ...app.getAppMetrics().map(metric => metric.pid)] };
  }
  if (candidate.type === "pi-desktop:meme-request" && typeof candidate.requestId === "string") {
    try {
      if (!dshMeme) throw new Error("DSH Meme desktop host unavailable");
      const input = candidate.value as { action?: string; path?: string; method?: string; body?: string; autoStart?: boolean };
      let value: unknown;
      if (candidate.action === "status") value = desktopExtensions.status("dsh-meme");
      else if (candidate.action === "action" && typeof input?.action === "string") value = await desktopExtensions.action("dsh-meme", input.action);
      else if (candidate.action === "preferences" && typeof input?.autoStart === "boolean") value = desktopExtensions.preferences("dsh-meme", { autoStart: input.autoStart });
      else if (candidate.action === "http" && typeof input?.path === "string" && (!input.method || ["GET", "POST"].includes(input.method))) value = await dshMeme.http(input.path, input.method, input.body);
      else throw new Error("Invalid meme bridge request");
      return { type: "pi-desktop:meme-response", requestId: candidate.requestId, ok: true, value };
    } catch (error) { return { type: "pi-desktop:meme-response", requestId: candidate.requestId, ok: false, error: error instanceof Error ? error.message : "Meme bridge failed" }; }
  }
  if (candidate.type === "pi-desktop:network-request" && typeof candidate.requestId === "string" && /^[a-f0-9-]{36}$/.test(candidate.requestId)) {
    const requestId = candidate.requestId;
    try {
      let value: boolean | string;
      if (candidate.action === "apply") value = await applyDesktopNetworkProxy(candidate.value);
      else if (candidate.action === "resolve" && typeof candidate.value === "string" && candidate.value.length <= 8_192) {
        const url = new URL(candidate.value);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid network URL");
        // This partition always follows the OS, independently of manual app settings.
        const system = electronSession.fromPartition("piora-system-network");
        value = await system.resolveProxy(url.href);
      } else throw new Error("Invalid network operation");
      return { type: "pi-desktop:network-response", requestId, ok: true, value };
    } catch (error) {
      return { type: "pi-desktop:network-response", requestId, ok: false, error: error instanceof Error ? error.message : "Network request failed" };
    }
  }
  if (candidate.type === "pi-desktop:ssh-vault-request" && typeof candidate.requestId === "string" && /^[a-f0-9-]{36}$/.test(candidate.requestId)) {
    const requestId = candidate.requestId;
    try {
      if (candidate.action !== "encrypt" && candidate.action !== "decrypt" && candidate.action !== "status") throw new Error("Invalid vault operation");
      if (typeof candidate.value !== "string" || candidate.value.length > 2 * 1024 * 1024) throw new Error("Invalid vault value");
      const available = safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
      if (candidate.action === "status") return { type: "pi-desktop:ssh-vault-response", requestId, ok: true, value: available ? "available" : "unavailable" };
      if (!available) throw new Error("System encryption is unavailable");
      const value = candidate.action === "encrypt"
        ? safeStorage.encryptString(candidate.value).toString("base64url")
        : safeStorage.decryptString(Buffer.from(candidate.value, "base64url"));
      return { type: "pi-desktop:ssh-vault-response", requestId, ok: true, value };
    } catch (error) {
      return { type: "pi-desktop:ssh-vault-response", requestId, ok: false, error: error instanceof Error ? error.message : "System encryption failed" };
    }
  }
  if (candidate.type === "pi-desktop:browser-agent-cancel") {
    if (typeof candidate.requestId === "string") { cancelBackgroundLogin(candidate.requestId); desktopBrowserManager?.cancelAgentRequest(candidate.requestId); }
    return undefined;
  }
  if (candidate.type === "pi-desktop:browser-agent-backend") {
    const backend = (candidate as { backend?: unknown }).backend;
    if (backend === "desktop" || backend === "playwright") desktopBrowserManager?.setReportedAgentBackend(backend);
    return undefined;
  }
  if (candidate.type === "pi-desktop:browser-agent-request") {
    const requestId = typeof candidate.requestId === "string" ? candidate.requestId : "";
    if (candidate.action === "recover_background_login" && typeof candidate.tabId === "string" && piAgentDirectoryPath) {
      try { return { type: "pi-desktop:browser-agent-response", requestId, ok: true, value: await recoverBackgroundLogin(piAgentDirectoryPath, requestId, candidate.tabId) }; }
      catch { return { type: "pi-desktop:browser-agent-response", requestId, ok: false, error: "Background login could not be restored" }; }
    }
    if (!desktopBrowserManager) return { type: "pi-desktop:browser-agent-response", requestId, ok: false, error: BRIDGE_UNAVAILABLE_ERROR };
    return desktopBrowserManager.handleAgentRequest(message);
  }
  if (candidate.type === "pi-desktop:clipboard-backup-request" && typeof candidate.requestId === "string" && /^[a-f0-9-]{36}$/.test(candidate.requestId)) {
    const requestId = candidate.requestId;
    try {
      if (!clipboardController) throw new Error("backup_clipboard_unavailable");
      const file = join(app.getPath("userData"), "clipboard", "backup-exports", `${requestId}.piora-clipboard`);
      await clipboardController.runtime.store.exportArchive(file);
      return { type: "pi-desktop:clipboard-backup-response", requestId, ok: true, snapshotId: requestId };
    } catch (error) { return { type: "pi-desktop:clipboard-backup-response", requestId, ok: false, error: error instanceof Error ? error.message : "backup_clipboard_unavailable" }; }
  }
  return undefined;
}

function installRendererDiagnostics(window: BrowserWindow, surface: "Main" | "Companion", log: Logger): void {
  window.webContents.on("console-message", (event) => {
    if (event.level !== "error") return;
    log.error(`${surface} renderer console error`, {
      message: event.message.slice(0, MAX_RENDERER_CONSOLE_MESSAGE_LENGTH),
      lineNumber: event.lineNumber,
      sourceId: event.sourceId,
    });
  });
  window.on("unresponsive", () => {
    log.error(`${surface} renderer became unresponsive`);
  });
}

async function clearObsoleteDesktopWebCaches(log: Logger): Promise<void> {
  await runOptionalStartupTask("Desktop cache cleanup", async () => {
    const runtimeSession = electronSession.fromPartition(DESKTOP_PARTITION, { cache: true });
    try {
      // Piora used to register its browser PWA service worker inside Electron's
      // persistent partition. Across desktop upgrades that worker could retain
      // an older Next.js asset graph and crash hydration before the app mounted.
      // This partition is app-owned, and these two stores contain no user data.
      await runtimeSession.clearStorageData({
        storages: ["serviceworkers", "cachestorage"],
      });
      log.info("Cleared obsolete desktop service worker caches");
    } catch (error) {
      // Cache cleanup is hardening, not a startup dependency. The renderer-side
      // cleanup in PwaRegistration gets another chance after a successful mount.
      log.warn("Unable to clear obsolete desktop service worker caches", error);
    }
  }, log);
}

function prepareWritableDirectory(directory: string): string {
  const resolvedDirectory = resolve(directory);
  mkdirSync(resolvedDirectory, { recursive: true });
  accessSync(resolvedDirectory, fsConstants.R_OK | fsConstants.W_OK);
  return resolvedDirectory;
}

function defaultPiAgentDirectory(): string {
  if (desktopDevelopmentRuntime) return resolve(app.getPath("userData"), "agent");
  return resolve(app.getPath("home"), ".pi", "agent");
}

function resolvePiAgentDirectory(log: Logger): string {
  const configuredByEnvironment = process.env[PI_AGENT_DIRECTORY_ENV]?.trim();
  if (configuredByEnvironment) return prepareWritableDirectory(configuredByEnvironment);
  const configuredBySettings = readPiAgentDirectory(app.getPath("userData"), log);
  return prepareWritableDirectory(configuredBySettings ?? defaultPiAgentDirectory());
}

function installPortableDesktopShortcut(log: Logger): PortableShortcutResult | undefined {
  try {
    const description = app.getLocale().toLowerCase().startsWith("zh")
      ? brandText("启动 Piora")
      : brandText("Launch Piora");
    const result = ensurePortableDesktopShortcut({
      platform: process.platform,
      isPackaged: app.isPackaged,
      isSmokeTest: PORTABLE_SMOKE_TEST,
      appVersion: app.getVersion(),
      ...(process.env.PORTABLE_EXECUTABLE_FILE
        ? { portableExecutablePath: process.env.PORTABLE_EXECUTABLE_FILE }
        : {}),
      packagedExecutablePath: process.execPath,
      desktopDirectory: app.getPath("desktop"),
      iconPath: join(process.resourcesPath, process.platform === "win32" ? "tray-icon.ico" : "tray-icon.png"),
      description,
      shell: {
        writeShortcutLink: (path, operation, details) => (
          shell.writeShortcutLink(path, operation, details)
        ),
      },
    });
    if (result.status === "created") log.info("Portable desktop shortcut created", result);
    if (result.status === "kept-existing") log.info("Portable desktop shortcut already exists", result);
    return result;
  } catch (error) {
    // A locked-down or redirected Desktop must not prevent Piora from starting.
    log.warn("Unable to create the portable desktop shortcut", error);
    return undefined;
  }
}

type ApplicationMenuId = "file" | "edit" | "view" | "help";

function sanitizeNotificationTaskTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return undefined;
  return Array.from(normalized).slice(0, MAX_NOTIFICATION_TASK_TITLE_LENGTH).join("");
}

function sanitizeNotificationSessionId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (
    !normalized
    || normalized.length > MAX_NOTIFICATION_SESSION_ID_LENGTH
    || /[\u0000-\u001f\u007f-\u009f]/.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

function isTrustedCompletionNotificationSender(event: IpcMainInvokeEvent): boolean {
  if (!serverUrl || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    return false;
  }
  return isAllowedAppUrl(event.senderFrame.url, serverUrl.origin);
}

function getCompletionNotificationCopy(taskTitle: string | undefined): {
  title: string;
  body: string;
} {
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  return {
    title: taskTitle ? `${taskTitle} - ${APP_DISPLAY_NAME}` : brandText("Piora"),
    body: isChinese
      ? brandText("任务已完成，可以回到 Piora 查看结果。")
      : brandText("Task completed. Open Piora to review the result."),
  };
}

function getAutomationNotificationCopy(taskTitle: string | undefined, status: "succeeded" | "failed" | "interrupted"): { title: string; body: string } {
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  const body = isChinese
    ? status === "succeeded" ? brandText("定时任务已完成，可以回到 Piora 查看结果。") : status === "interrupted" ? brandText("定时任务因 Piora 重启而中断。") : brandText("定时任务执行失败，请回到 Piora 查看详情。")
    : status === "succeeded" ? brandText("Scheduled task completed. Open Piora to review the result.") : status === "interrupted" ? brandText("Scheduled task was interrupted when Piora restarted.") : brandText("Scheduled task failed. Open Piora to review the details.");
  return { title: taskTitle ? `${taskTitle} - ${APP_DISPLAY_NAME}` : brandText("Piora"), body };
}

function getUserInputNotificationCopy(taskTitle: string | undefined): { title: string; body: string } {
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  return {
    title: taskTitle ? `${taskTitle} - ${APP_DISPLAY_NAME}` : brandText("Piora"),
    body: isChinese
      ? "模型提出了问题，正在等待你的回复。"
      : "The model asked a question and is waiting for your reply.",
  };
}

type CompletionNotificationRequest = {
  taskTitle?: unknown;
  sessionId?: unknown;
  status?: unknown;
  kind?: unknown;
};

function registerCompletionNotificationHandler(): void {
  ipcMain.removeHandler("pi:notification-session-listener");
  ipcMain.handle("pi:notification-session-listener", (event, signal: unknown) => {
    if (!isTrustedMainWindowSender(event)) return;
    if (signal === "ready") sessionNavigation.ready();
    else if (typeof signal === "number") sessionNavigation.acknowledge(signal);
  });
  ipcMain.removeHandler(COMPLETION_NOTIFICATION_CHANNEL);
  ipcMain.handle(
    COMPLETION_NOTIFICATION_CHANNEL,
    (event, requested: unknown): boolean => {
      if (!isTrustedCompletionNotificationSender(event)) {
        logger?.warn("Blocked completion notification from an untrusted renderer");
        return false;
      }
      if (!Notification.isSupported()) return false;

      const payload = typeof requested === "string"
        ? { taskTitle: requested as unknown }
        : requested && typeof requested === "object" ? requested as CompletionNotificationRequest : null;
      const status = payload && (payload.status === "succeeded" || payload.status === "failed" || payload.status === "interrupted") ? payload.status : null;
      const kind = payload && payload.kind === "user-input" ? "user-input" : status ? "automation" : "completion";
      const title = sanitizeNotificationTaskTitle(payload?.taskTitle);
      const sessionId = sanitizeNotificationSessionId(payload?.sessionId);
      const copy = kind === "user-input"
        ? getUserInputNotificationCopy(title)
        : status ? getAutomationNotificationCopy(title, status) : getCompletionNotificationCopy(title);
      const notification = new Notification({ ...copy, silent: false });
      notification.on("click", () => {
        if (!focusMainWindow() || !sessionId || !mainWindow || mainWindow.isDestroyed()) return;
        sessionNavigation.open(sessionId);
      });
      notification.show();
      return true;
    },
  );
}

// Apply Chromium's sandbox to every renderer created by this application.
app.enableSandbox();

function sendMenuAction(action: string): void {
  mainWindow?.webContents.send("pi:menu-action", action);
}

function menuAccelerator(id: DesktopShortcutId): string | undefined {
  return toElectronAccelerator(keyboardShortcutBindings[id]);
}

function menuAcceleratorOption(id: DesktopShortcutId): { accelerator: string } | Record<string, never> {
  const accelerator = menuAccelerator(id);
  return accelerator ? { accelerator } : {};
}

function registerKeyboardShortcutHandler(): void {
  ipcMain.removeHandler(KEYBOARD_SHORTCUTS_CHANNEL);
  ipcMain.handle(KEYBOARD_SHORTCUTS_CHANNEL, (event, requested: unknown): boolean => {
    if (!isTrustedMainWindowSender(event)) return false;
    const parsed = parseDesktopShortcutBindings(requested);
    if (!parsed) {
      logger?.warn("Rejected invalid keyboard shortcut settings from renderer");
      return false;
    }
    const previous = keyboardShortcutBindings;
    keyboardShortcutBindings = parsed;
    const companionShortcutRegistered = syncCompanionPanelShortcut();
    const clipboardShortcutRegistered = clipboardController?.setShortcut(desktopDevelopmentRuntime ? undefined : toElectronAccelerator(parsed["companion.clipboard"])) ?? true;
    if (!companionShortcutRegistered || !clipboardShortcutRegistered) {
      keyboardShortcutBindings = previous;
      syncCompanionPanelShortcut();
      clipboardController?.setShortcut(desktopDevelopmentRuntime ? undefined : toElectronAccelerator(previous["companion.clipboard"]));
      return false;
    }
    installApplicationMenu();
    return true;
  });
}

function parseDesktopNetworkProxySettings(input: unknown): {
  mode: "system" | "manual" | "direct";
  proxyUrl: string;
  bypass: string;
} | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const candidate = input as Record<string, unknown>;
  if (candidate.mode !== "system" && candidate.mode !== "manual" && candidate.mode !== "direct") return null;
  if (typeof candidate.proxyUrl !== "string" || typeof candidate.bypass !== "string") return null;
  if (candidate.proxyUrl.length > 2_048 || candidate.bypass.length > 4_096) return null;
  if (candidate.mode === "manual") {
    try {
      const url = new URL(candidate.proxyUrl);
      if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
    } catch {
      return null;
    }
  }
  return { mode: candidate.mode, proxyUrl: candidate.proxyUrl, bypass: candidate.bypass };
}

function desktopBrowserProxy(settings: PetProxySettings): ProxyConfig {
  if (settings.mode !== "manual") return { mode: settings.mode };
  const custom = settings.bypass.split(/[;,\s]+/).filter(rule => rule && rule.toLowerCase() !== "<-loopback>");
  const bypass = ["localhost", "127.0.0.1", "[::1]", ...custom].join(",");
  return { mode: "fixed_servers", proxyRules: settings.proxyUrl, proxyBypassRules: bypass };
}

async function applyDesktopNetworkProxy(input: unknown): Promise<boolean> {
  const settings = parseDesktopNetworkProxySettings(input);
  if (!settings) return false;
  const shellSession = electronSession.fromPartition(DESKTOP_PARTITION, { cache: true });
  const targets = new Set([electronSession.defaultSession, autoUpdater.netSession]);
  try {
    const config = desktopBrowserProxy(settings);
    // System/PAC rules cannot be augmented with a fixed-server bypass list.
    // Keep the local UI partition off that route, including after a settings change.
    await Promise.all([
      shellSession.setProxy(settings.mode === "system" ? { mode: "direct" } : config),
      ...[...targets].map(target => target.setProxy(config)),
      desktopBrowserManager?.applyProxy(config) ?? electronSession.fromPartition(BROWSER_PARTITION, { cache: true }).setProxy(config),
    ]);
    dshPetProxy = settings;
    // The shell applies these settings while lazy startup chunks and SSE may
    // still be loading. Closing all connections aborts those active requests;
    // let them finish while new connections use the updated proxy settings.
    return true;
  } catch (error) {
    logger?.warn("Unable to apply desktop network proxy", {
      mode: settings.mode,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function registerNetworkProxyHandler(): void {
  ipcMain.removeHandler(NETWORK_PROXY_CHANNEL);
  ipcMain.handle(NETWORK_PROXY_CHANNEL, (event, input: unknown) => {
    if (!isTrustedMainWindowSender(event)) return false;
    return applyDesktopNetworkProxy(input);
  });
}

async function syncSavedDesktopNetworkProxy(): Promise<void> {
  if (!serverUrl || !applicationToken) return;
  const response = await fetch(new URL("/api/network-proxy", serverUrl), {
    headers: { [DESKTOP_TOKEN_HEADER]: applicationToken },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok || !await applyDesktopNetworkProxy(await response.json())) {
    throw new Error("Unable to apply saved application network proxy");
  }
}

function isUpdateAttentionState(state: DesktopUpdateState = desktopUpdateState): boolean {
  return state.status === "available"
    || state.status === "downloading"
    || state.status === "downloaded";
}

function updateVersionLabel(state: DesktopUpdateState): string {
  return state.availableVersion ? ` v${state.availableVersion}` : "";
}

function showDesktopMessage(options: MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

function notifyUpdateAvailable(state: DesktopUpdateState): void {
  if (!Notification.isSupported()) return;
  const chinese = app.getLocale().toLowerCase().startsWith("zh");
  const version = updateVersionLabel(state);
  const notification = new Notification({
    title: chinese ? `${APP_DISPLAY_NAME}${version} 可以更新` : `${APP_DISPLAY_NAME}${version} is available`,
    body: chinese
      ? "点击应用顶部的下载图标，查看本次更新内容和下载进度。"
      : "Use the download icon in the title bar to review changes and download progress.",
    silent: false,
  });
  notification.on("click", () => focusMainWindow("open-update"));
  notification.show();
}

function publishDesktopUpdateState(state: Readonly<DesktopUpdateState>): void {
  const previousStatus = desktopUpdateState.status;
  desktopUpdateState = { ...state };
  if (applicationMenu) installApplicationMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(DESKTOP_UPDATE_STATE_CHANNEL, desktopUpdateState);
  }
  if (state.status === "available" && previousStatus !== "available" && !updateSchedule.enabled) {
    notifyUpdateAvailable(desktopUpdateState);
  }
}

function registerDesktopUpdateStateHandler(): void {
  ipcMain.removeHandler("pi:update-schedule-get");
  ipcMain.handle("pi:update-schedule-get", (event) => {
    if (!isTrustedMainWindowSender(event)) return null;
    const supported = desktopUpdateState.status !== "unsupported";
    return {
      ...updateSchedule,
      enabled: supported ? updateSchedule.enabled : false,
      supported,
      unsupportedReason: desktopUpdateState.unsupportedReason,
    };
  });
  ipcMain.removeHandler("pi:update-schedule-set");
  ipcMain.handle("pi:update-schedule-set", (event, input: unknown) => {
    if (!isTrustedMainWindowSender(event) || !logger) return null;
    const next = parseUpdateSchedule(input);
    if (next.enabled && desktopUpdateState.status === "unsupported") throw new Error("Scheduled updates require the Windows installer edition");
    // A renderer cannot forge the scheduler's completion marker.
    const saved: UpdateSchedule = { enabled: next.enabled, time: next.time,
      ...(updateSchedule.lastCompletedDay ? { lastCompletedDay: updateSchedule.lastCompletedDay } : {}) };
    if (!writeUpdateSchedule(app.getPath("userData"), saved, logger)) throw new Error("Unable to save update schedule");
    updateSchedule = saved;
    return { ...saved, supported: desktopUpdateState.status !== "unsupported", unsupportedReason: desktopUpdateState.unsupportedReason };
  });
  ipcMain.removeHandler("pi:update-blocker");
  ipcMain.handle("pi:update-blocker", (event, key: unknown, blocked: unknown) => {
    if (!isTrustedMainWindowSender(event) || typeof key !== "string" || key.length > 2048 || typeof blocked !== "boolean") return;
    if (blocked) updateBlockers.add(key); else updateBlockers.delete(key);
  });
  ipcMain.removeHandler(DESKTOP_UPDATE_STATE_GET_CHANNEL);
  ipcMain.handle(DESKTOP_UPDATE_STATE_GET_CHANNEL, (event): DesktopUpdateState | null => {
    if (!isTrustedMainWindowSender(event)) return null;
    return { ...desktopUpdateState };
  });

  ipcMain.removeHandler(DESKTOP_UPDATE_CHECK_CHANNEL);
  ipcMain.handle(DESKTOP_UPDATE_CHECK_CHANNEL, async (event): Promise<DesktopUpdateState | null> => {
    if (!isTrustedMainWindowSender(event) || !desktopUpdateController) return null;
    await desktopUpdateController.checkForUpdates();
    return { ...desktopUpdateController.getState() };
  });

  ipcMain.removeHandler(DESKTOP_UPDATE_DOWNLOAD_CHANNEL);
  ipcMain.handle(DESKTOP_UPDATE_DOWNLOAD_CHANNEL, async (event): Promise<DesktopUpdateState | null> => {
    if (!isTrustedMainWindowSender(event) || !desktopUpdateController) return null;
    await desktopUpdateController.downloadUpdate();
    return { ...desktopUpdateController.getState() };
  });

  ipcMain.removeHandler(DESKTOP_UPDATE_INSTALL_CHANNEL);
  ipcMain.handle(DESKTOP_UPDATE_INSTALL_CHANNEL, async (event): Promise<boolean> => {
    if (!isTrustedMainWindowSender(event)) return false;
    return installDownloadedDesktopUpdate(false);
  });
}

async function installDownloadedDesktopUpdate(confirmInstallation = true, silent = false): Promise<boolean> {
  if (desktopUpdateInstallPromise) return desktopUpdateInstallPromise;
  const pending = Promise.resolve().then(() => performDownloadedDesktopUpdate(confirmInstallation, silent));
  desktopUpdateInstallPromise = pending;
  try {
    return await pending;
  } finally {
    if (desktopUpdateInstallPromise === pending) desktopUpdateInstallPromise = undefined;
  }
}

async function canCloseForDesktopUpdate(chinese: boolean, silent: boolean): Promise<boolean> {
  if (quitRequested || shutdownPromise || shutdownComplete || desktopUpdateState.status !== "downloaded") return false;
  if (silent && (runningTaskCount > 0 || powerMonitor.getSystemIdleTime() < 60)) return false;
  if (updateBlockers.size === 0) return true;
  if (!silent) {
    await showDesktopMessage({
      type: "warning",
      title: chinese ? "暂时不能安装更新" : "Update cannot be installed yet",
      message: chinese ? "有文件尚未保存" : "A file has unsaved changes",
      detail: chinese ? "请先保存文件，再选择“安装并重启”。" : "Save your files, then choose Install and restart.",
      buttons: [chinese ? "知道了" : "OK"],
      defaultId: 0,
    });
  }
  return false;
}

async function confirmForceDesktopUpdate(chinese: boolean): Promise<boolean> {
  const result = await showDesktopMessage({
    type: "warning",
    title: chinese ? brandText("安装 Piora 更新") : brandText("Install Piora update"),
    message: chinese ? "仍有会话正在执行" : "Sessions are still running",
    detail: chinese
      ? "继续更新会中断正在执行的会话。已保存的聊天记录会保留。"
      : "Installing the update will interrupt running sessions. Saved chat history will be kept.",
    buttons: chinese ? ["取消", "强制关闭并更新"] : ["Cancel", "Force close and update"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return result.response === 1;
}

async function performDownloadedDesktopUpdate(confirmInstallation: boolean, silent: boolean): Promise<boolean> {
  if (!desktopUpdateController || desktopUpdateState.status !== "downloaded" || quitRequested || shutdownComplete) return false;
  if (silent && (quitRequested || updateBlockers.size > 0 || powerMonitor.getSystemIdleTime() < 60)) return false;
  // Scheduled installs prepare before acquiring the server's update lease.
  // Manual installs refresh here, while the app and its running tasks stay alive.
  if (!silent && !await desktopUpdateController.prepareForInstall()) return false;
  const chinese = applicationMenuLocale ? applicationMenuLocale === "zh-CN" : app.getLocale().toLowerCase().startsWith("zh");
  if (!await canCloseForDesktopUpdate(chinese, silent)) return false;
  const taskCount = silent ? runningTaskCount : (await refreshTrayTaskCount()) ?? runningTaskCount;
  const hasRunningTasks = taskCount > 0;
  if (hasRunningTasks) {
    if (silent || !await confirmForceDesktopUpdate(chinese)) return false;
  } else if (confirmInstallation && !silent) {
    const result = await showDesktopMessage({
      type: "question",
      title: chinese ? brandText("安装 Piora 更新") : brandText("Install Piora update"),
      message: chinese
        ? `安装并重启 ${APP_DISPLAY_NAME}${updateVersionLabel(desktopUpdateState)}？`
        : `Install ${APP_DISPLAY_NAME}${updateVersionLabel(desktopUpdateState)} and restart?`,
      detail: chinese
        ? brandText("Piora 会安全停止本地服务，安装完成后自动重新打开。会话和设置数据不会被删除。")
        : brandText("Piora will safely stop its local service and reopen after installation. Chats and settings will not be deleted."),
      buttons: [chinese ? "安装并重启" : "Install and restart", chinese ? "稍后" : "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (result.response !== 0) return false;
  }

  // The updater marks shutdown complete before Electron's before-quit handler.
  // Prepare and destroy mirrors here too, so their close guards cannot keep
  // the old application alive after its local service has stopped.
  if (harmonyWindows && !await harmonyWindows.prepareQuit(silent)) return false;
  // A session can start while a confirmation is open. Ask before closing
  // unless the user already approved interrupting running sessions.
  if (!silent && !hasRunningTasks) {
    const currentTaskCount = (await refreshTrayTaskCount()) ?? runningTaskCount;
    if (currentTaskCount > 0 && !await confirmForceDesktopUpdate(chinese)) return false;
  }
  if (!await canCloseForDesktopUpdate(chinese, silent)) return false;
  let observer: Awaited<ReturnType<typeof prepareScheduledInstaller>> | undefined;
  if (silent) {
    try {
      observer = await prepareScheduledInstaller(desktopUpdateController.scheduledPackage(), {
        userData: app.getPath("userData"), executable: process.execPath, chinese, parentPid: process.pid,
        helper: join(__dirname, "scheduled-installer.exe"),
      });
    } catch (error) {
      logger?.error("Scheduled installer unavailable", error);
      rememberUpdateAttempt();
      dialog.showErrorBox(chinese ? "自动更新未启动，应用仍保持打开" : "Update deferred. The app is still running.",
        error instanceof Error ? error.message : String(error));
      return false;
    }
    if (!await canCloseForDesktopUpdate(chinese, true)) { observer.cancel(); return false; }
  }
  quitRequested = true;
  try {
    harmonyWindows?.destroy();
    shutdownPromise ??= stopApplication();
    await shutdownPromise;
    shutdownComplete = true;
    if (observer) {
      await observer.install();
      rememberUpdateAttempt();
      app.quit();
    } else if (!desktopUpdateController.quitAndInstall(silent)) {
      throw new Error("The downloaded desktop update is no longer available.");
    }
    return true;
  } catch (error) {
    observer?.cancel();
    logger?.error("Unable to launch the downloaded desktop update", error);
    if (error instanceof ClipboardDraftFlushError) {
      quitRequested = false; shutdownPromise = undefined;
      dialog.showErrorBox(chinese ? "编辑草稿尚未保存" : "Edit draft is not saved", chinese ? "请回到剪贴板重试保存草稿，然后再安装更新。应用仍保持打开。" : error.message);
      return false;
    }
    shutdownComplete = true;
    if (silent) rememberUpdateAttempt();
    dialog.showErrorBox(
      chinese ? brandText("无法安装 Piora 更新") : brandText("Unable to install Piora update"),
      error instanceof Error ? error.message : String(error),
    );
    app.relaunch();
    app.quit();
    return false;
  }
}

async function handleDesktopUpdateMenuAction(): Promise<void> {
  const chinese = app.getLocale().toLowerCase().startsWith("zh");
  const controller = desktopUpdateController;
  if (!controller || desktopUpdateState.status === "unsupported") {
    await shell.openExternal("https://github.com/kexijiang/Piora/releases/latest");
    return;
  }
  if (desktopUpdateState.status === "checking") return;
  if (isUpdateAttentionState()) {
    focusMainWindow("open-update");
    return;
  }

  await controller.checkForUpdates();
  const checked = controller.getState();
  if (checked.status === "up-to-date") {
    focusMainWindow("open-update");
  } else if (checked.status === "available") {
    focusMainWindow("open-update");
  } else if (checked.status === "error") {
    await showDesktopMessage({
      type: "error",
      title: chinese ? "检查更新失败" : "Update check failed",
      message: chinese ? "暂时无法检查更新" : brandText("Piora could not check for updates"),
      ...(checked.error ? { detail: checked.error } : {}),
      buttons: [chinese ? "知道了" : "OK"],
      defaultId: 0,
    });
  }
}

function rememberUpdateAttempt(): void {
  updateSchedule = { ...updateSchedule, lastCompletedDay: localUpdateDay(new Date()) };
  if (logger) writeUpdateSchedule(app.getPath("userData"), updateSchedule, logger);
}

function initializeDesktopUpdater(log: Logger): void {
  updateSchedule = readUpdateSchedule(app.getPath("userData"), log);
  // A test profile isolates app data, but NSIS still targets the user's installation.
  const supported = app.isPackaged
    && process.platform === "win32"
    && !PORTABLE_SMOKE_TEST
    && !DESKTOP_UI_TEST
    && !process.env.PORTABLE_EXECUTABLE_FILE;
  const currentVersion = app.getVersion();
  // Every supported installer checks beta and stable releases together.
  const audience = "preview";
  desktopUpdateController = new DesktopUpdateController(
    supported ? autoUpdater : null,
    currentVersion,
    log,
    {
      audience,
      source: "github",
      validateUpdateInfo: info => validateBrandUpdateInfo(info, APP_BRAND),
      prepareCheck: async () => {
        const source = "github";
        try {
          return await preparePreviewUpdateFeed(autoUpdater, currentVersion,
            url => net.fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30_000) }), log,
            { audience, brand: APP_BRAND, feed: configuredUpdateFeed(source),
              onLatestVersion: version => desktopUpdateController?.setLatestVersion(version) });
        } catch (error) {
          throw new Error(source + ": " + (error instanceof Error ? error.message : String(error)));
        }
      },
    },
  );
  desktopUpdateController.subscribe(publishDesktopUpdateState);
  registerDesktopUpdateStateHandler();
  if (desktopUpdateController.getState().status === "unsupported") return;

  if (supported) {
    const chinese = app.getLocale().toLowerCase().startsWith("zh");
    try {
      const failure = readScheduledFailure(app.getPath("userData"), currentVersion, chinese);
      if (failure) {
        log.warn("Previous scheduled installation failed", failure);
        rememberUpdateAttempt();
        dialog.showErrorBox(chinese ? "夜间更新未完成" : "Scheduled update incomplete", failure);
      }
    } catch (error) { log.warn("Cannot read the last installer result", error); }
  }
  const scheduler = new ScheduledDesktopUpdater({
    controller: desktopUpdateController,
    read: () => updateSchedule,
    complete: (day) => {
      updateSchedule = { ...updateSchedule, lastCompletedDay: day };
      writeUpdateSchedule(app.getPath("userData"), updateSchedule, log);
    },
    canInstall: async () => {
      if (quitRequested || updateBlockers.size > 0 || powerMonitor.getSystemIdleTime() < 60 || !serverUrl || !applicationToken) return false;
      // Fail closed on unknown server state; a stale tray count must never stop a run.
      try {
        const response = await fetch(new URL("/api/agent/running", serverUrl), {
          headers: { [DESKTOP_TOKEN_HEADER]: applicationToken }, signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) return false;
        const state = await response.json() as { runningSessionIds?: unknown };
        return Array.isArray(state.runningSessionIds) && state.runningSessionIds.length === 0;
      } catch { return false; }
    },
    install: async () => {
      if (!serverUrl || !applicationToken) return false;
      const url = new URL("/api/desktop/update-lease", serverUrl);
      const headers = { [DESKTOP_TOKEN_HEADER]: applicationToken, "Content-Type": "application/json" };
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ action: "acquire" }), signal: AbortSignal.timeout(5_000) });
      if (!response.ok) return false;
      const lease = await response.json() as { token?: unknown };
      if (typeof lease.token !== "string") return false;
      try { return await installDownloadedDesktopUpdate(false, true); }
      finally {
        if (serverUrl) await fetch(url, { method: "POST", headers, body: JSON.stringify({ action: "release", token: lease.token }), signal: AbortSignal.timeout(5_000) }).catch(() => {});
      }
    },
    onError: (error) => log.warn("Scheduled update deferred; retrying in 15 minutes", error),
  });
  scheduledUpdateTimer = setInterval(() => { void scheduler.tick(); }, 30_000);
  scheduledUpdateTimer.unref();

  automaticUpdateCheckTimer = setTimeout(() => {
    automaticUpdateCheckTimer = undefined;
    void desktopUpdateController?.checkForUpdates();
  }, 5_000);
  automaticUpdateCheckTimer.unref();
}

function installApplicationMenu(): void {
  const zh = applicationMenuLocale ? applicationMenuLocale === "zh-CN" : app.getLocale().toLowerCase().startsWith("zh");
  const copy = zh ? {
    file: "文件", edit: "编辑", view: "视图", help: "帮助",
    newSession: "新聊天", openFolder: "打开文件夹", close: "关闭", quit: brandText("退出 Piora"), restart: brandText("重启 Piora"),
    undo: "撤销", redo: "重做", cut: "剪切", copy: "复制", paste: "粘贴", delete: "删除", selectAll: "全选", settings: "设置",
    sidebar: "切换侧栏", activity: "活动视图", files: "切换文件面板", commands: "打开命令面板", review: "打开审查面板", browser: "浏览器", companion: "显示/隐藏桌面宠物", find: "搜索聊天记录",
    actualSize: "实际大小", zoomIn: "放大", zoomOut: "缩小", fullscreen: "切换全屏",
    documentation: "文档", about: brandText("关于 Piora"), aboutDetail: "基于 Pi Agent 与 pi-web 的开源桌面应用。",
    checkUpdates: "检查更新…", checkingUpdates: "正在检查更新…", updateAvailable: "有更新",
    downloadingUpdate: "正在下载更新", restartToInstall: "安装并重启", retryUpdate: "检查更新失败，点击重试",
    installAutoUpdateEdition: "获取支持自动更新的安装版…",
  } : {
    file: "File", edit: "Edit", view: "View", help: "Help",
    newSession: "New chat", openFolder: "Open folder", close: "Close", quit: brandText("Quit Piora"), restart: brandText("Restart Piora"),
    undo: "Undo", redo: "Redo", cut: "Cut", copy: "Copy", paste: "Paste", delete: "Delete", selectAll: "Select all", settings: "Settings",
    sidebar: "Toggle sidebar", activity: "Activity view", files: "Toggle Files panel", commands: "Open Commands panel", review: "Open Review panel", browser: "Browser", companion: "Show/hide desktop pet", find: "Search conversations",
    actualSize: "Actual size", zoomIn: "Zoom in", zoomOut: "Zoom out", fullscreen: "Toggle full screen",
    documentation: "Documentation", about: brandText("About Piora"), aboutDetail: "An open-source desktop application built with Pi Agent and pi-web.",
    checkUpdates: "Check for updates…", checkingUpdates: "Checking for updates…", updateAvailable: "Update available",
    downloadingUpdate: "Downloading update", restartToInstall: "Install and restart", retryUpdate: "Update check failed — retry",
    installAutoUpdateEdition: "Get the auto-updating installer…",
  };
  const editRoles: MenuItemConstructorOptions[] = [
    { role: "undo", label: copy.undo },
    { role: "redo", label: copy.redo },
    { type: "separator" },
    { role: "cut", label: copy.cut },
    { role: "copy", label: copy.copy },
    { role: "paste", label: copy.paste },
    { role: "delete", label: copy.delete },
    { type: "separator" },
    { role: "selectAll", label: copy.selectAll },
    { type: "separator" },
    { label: copy.settings, ...menuAcceleratorOption("settings.general"), click: () => sendMenuAction("settings") },
  ];
  const updateVersion = updateVersionLabel(desktopUpdateState);
  const updateItem: MenuItemConstructorOptions = (() => {
    switch (desktopUpdateState.status) {
      case "unsupported":
        return { label: copy.installAutoUpdateEdition, click: () => { void handleDesktopUpdateMenuAction(); } };
      case "checking":
        return { label: copy.checkingUpdates, enabled: false };
      case "available":
        return {
          label: `${copy.updateAvailable}: ${APP_DISPLAY_NAME}${updateVersion} — ${zh ? "点击下载" : "click to download"}`,
          click: () => { void handleDesktopUpdateMenuAction(); },
        };
      case "downloading":
        return {
          label: `${copy.downloadingUpdate}${desktopUpdateState.progressPercent === undefined ? "…" : ` ${desktopUpdateState.progressPercent}%`}`,
          enabled: false,
        };
      case "downloaded":
        return {
          label: `${copy.restartToInstall} ${APP_DISPLAY_NAME}${updateVersion}`,
          click: () => { void handleDesktopUpdateMenuAction(); },
        };
      case "error":
        return { label: copy.retryUpdate, click: () => { void handleDesktopUpdateMenuAction(); } };
      default:
        return { label: copy.checkUpdates, click: () => { void handleDesktopUpdateMenuAction(); } };
    }
  })();

  const template: MenuItemConstructorOptions[] = [
    {
      id: "app-menu-file",
      label: copy.file,
      submenu: [
        { label: copy.newSession, ...menuAcceleratorOption("navigate.newSession"), click: () => sendMenuAction("new-session") },
        { label: copy.openFolder, ...menuAcceleratorOption("navigate.chooseProject"), click: () => sendMenuAction("choose-project") },
        { type: "separator" },
        { role: "close", label: copy.close, accelerator: "CmdOrCtrl+W" },
        { type: "separator" },
        { id: "app-menu-restart", label: copy.restart, enabled: !quitRequested && !restartConfirmationPending, click: () => { void requestDesktopRestart(); } },
        { role: "quit", label: copy.quit, accelerator: "CmdOrCtrl+Q" },
      ],
    },
    { id: "app-menu-edit", label: copy.edit, submenu: editRoles },
    {
      id: "app-menu-view",
      label: copy.view,
      submenu: [
        { label: copy.sidebar, ...menuAcceleratorOption("panel.toggleSidebar"), click: () => sendMenuAction("toggle-sidebar") },
        { label: copy.activity, ...menuAcceleratorOption("navigate.activity"), registerAccelerator: false, click: () => sendMenuAction("activity-view") },
        { label: copy.files, ...menuAcceleratorOption("panel.files"), click: () => sendMenuAction("toggle-files") },
        { label: copy.commands, ...menuAcceleratorOption("panel.commands"), click: () => sendMenuAction("open-commands") },
        { label: copy.review, ...menuAcceleratorOption("panel.review"), click: () => sendMenuAction("open-review") },
        { label: copy.browser, ...menuAcceleratorOption("panel.browser"), click: () => sendMenuAction("open-browser") },
        { label: copy.companion, click: () => sendMenuAction("toggle-companion") },
        { type: "separator" },
        { label: copy.find, ...menuAcceleratorOption("navigate.searchChats"), click: () => sendMenuAction("search-chats") },
        { type: "separator" },
        { label: copy.zoomIn, role: "zoomIn" },
        { label: copy.zoomOut, role: "zoomOut" },
        { label: copy.actualSize, role: "resetZoom" },
        { type: "separator" },
        { label: copy.fullscreen, role: "togglefullscreen" },
      ],
    },
    {
      id: "app-menu-help",
      label: isUpdateAttentionState() ? `${copy.help} (${copy.updateAvailable})` : copy.help,
      submenu: [
        updateItem,
        { type: "separator" },
        { label: copy.documentation, click: () => shell.openExternal("https://github.com/kexijiang/piora#readme") },
        {
          label: copy.about,
          click: () => {
            const options: MessageBoxOptions = {
              type: "info",
              title: copy.about,
              message: `${APP_DISPLAY_NAME} ${app.getVersion()}`,
              detail: copy.aboutDetail,
            };
            void (mainWindow
              ? dialog.showMessageBox(mainWindow, options)
              : dialog.showMessageBox(options));
          },
        },
      ],
    },
  ];

  applicationMenu = Menu.buildFromTemplate(withSymbolicMenuShortcuts(template, process.platform));
  Menu.setApplicationMenu(applicationMenu);
}

function registerApplicationMenuPopupHandler(): void {
  ipcMain.removeHandler(APPLICATION_MENU_LOCALE_CHANNEL);
  ipcMain.handle(APPLICATION_MENU_LOCALE_CHANNEL, (event, locale: unknown): boolean => {
    if (!isTrustedMainWindowSender(event) || (locale !== "en" && locale !== "zh-CN")) return false;
    if (applicationMenuLocale !== locale) {
      applicationMenuLocale = locale;
      installApplicationMenu();
    }
    return true;
  });
  ipcMain.removeHandler(APPLICATION_MENU_CHANNEL);
  ipcMain.handle(
    APPLICATION_MENU_CHANNEL,
    async (event, requestedMenu: unknown, requestedX: unknown, requestedY: unknown): Promise<boolean> => {
      if (
        !serverUrl
        || !event.senderFrame
        || event.senderFrame !== event.sender.mainFrame
        || !isAllowedAppUrl(event.senderFrame.url, serverUrl.origin)
      ) {
        logger?.warn("Blocked application menu request from an untrusted renderer");
        return false;
      }

      const allowedMenus: readonly ApplicationMenuId[] = ["file", "edit", "view", "help"];
      if (typeof requestedMenu !== "string" || !allowedMenus.includes(requestedMenu as ApplicationMenuId)) {
        return false;
      }
      const window = mainWindow;
      const submenu = applicationMenu?.getMenuItemById(`app-menu-${requestedMenu}`)?.submenu;
      if (!window || window.isDestroyed() || !submenu) return false;

      const x = Number.isFinite(requestedX) ? Math.max(0, Math.round(requestedX as number)) : undefined;
      const y = Number.isFinite(requestedY) ? Math.max(0, Math.round(requestedY as number)) : DESKTOP_TITLE_BAR_HEIGHT;
      await new Promise<void>((resolvePopup) => {
        submenu.popup({ window, ...(x === undefined ? {} : { x }), y, callback: resolvePopup });
      });
      return true;
    },
  );
}

function isTrustedMainWindowSender(event: IpcMainInvokeEvent): boolean {
  return Boolean(
    serverUrl
    && mainWindow
    && !mainWindow.isDestroyed()
    && event.sender === mainWindow.webContents
    && event.senderFrame
    && event.senderFrame === event.sender.mainFrame
    && isAllowedAppUrl(event.senderFrame.url, serverUrl.origin),
  );
}

function initializeDshMeme(): void {
  if (!piAgentDirectoryPath) throw new Error("Pi data directory is unavailable");
  const closePanel = () => { dshMemePanel?.destroy(); dshMemePanel = undefined; };
  const manager = new DshMemeManager({
    root: join(piAgentDirectoryPath, "piora", "desktop-extensions", "dsh-meme"),
    host: join(__dirname, "dsh-meme-host.js"),
    network: () => memeNetwork(process.env, dshPetProxy),
    closePanel,
    model: async input => {
      if (!serverUrl || !applicationToken) throw new Error("Piora is restarting");
      const response = await fetch(new URL("/api/desktop/dsh-meme/model", serverUrl), { method: "POST", headers: { [DESKTOP_TOKEN_HEADER]: applicationToken, "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(120000) });
      const data = await response.json() as { value?: unknown; error?: string };
      if (!response.ok) throw new Error(data.error || "Meme model request failed"); return data.value;
    },
    openPanel: async (url, token) => {
      if (dshMemePanel && !dshMemePanel.isDestroyed()) { dshMemePanel.focus(); return; }
      const window = new BrowserWindow({ width: 1000, height: 800, title: "DSH Meme 0.1.76", show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "dsh-meme-panel" } });
      dshMemePanel = window;
      const origin = new URL(url).origin;
      window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        if (new URL(details.url).origin === origin) headers.Authorization = `Bearer ${token}`;
        else delete headers.Authorization;
        callback({ requestHeaders: headers });
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, target) => { if (new URL(target).origin !== origin) event.preventDefault(); });
      window.on("closed", () => { if (dshMemePanel === window) dshMemePanel = undefined; });
      try { await window.loadURL(url); window.show(); } catch (error) { window.destroy(); throw error; }
    },
  });
  desktopExtensions.register("dsh-meme", {
    status: () => manager.status(), action: action => manager.action(action),
    log: () => manager.log(),
    preferences: value => typeof value.autoStart === "boolean" ? manager.setAutoStart(value.autoStart) : manager.status(),
    restore: () => manager.restore(), dispose: () => manager.dispose(),
  });
  dshMeme = manager;
  desktopExtensions.restore("dsh-meme");
}

function initializeDshPet(): void {
  if (!piAgentDirectoryPath) throw new Error("Pi data directory is unavailable");
  const manager = new DshPetManager({
    root: preparePetRoot(piAgentDirectoryPath, app.getPath("userData")),
    network: () => petNetwork(process.env, dshPetProxy),
    tasks: async () => {
      if (!serverUrl || !applicationToken) throw new Error("Piora is restarting");
      const response = await fetch(new URL("/api/desktop/dsh-pet/tasks", serverUrl), {
        headers: { [DESKTOP_TOKEN_HEADER]: applicationToken }, signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error(`Task status unavailable: ${response.status}`);
      const payload = await response.json() as { tasks?: import("./dsh-pet-types.js").PetTaskSnapshot[] };
      if (!Array.isArray(payload.tasks)) throw new Error("Invalid task snapshot");
      return payload.tasks;
    },
    openSettings: async url => {
      if (dshPetSettings && !dshPetSettings.isDestroyed()) { dshPetSettings.focus(); return; }
      const window = new BrowserWindow({ width: 920, height: 760, title: "DSH Pet", show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "dsh-pet-settings" } });
      dshPetSettings = window;
      const origin = new URL(url).origin;
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, destination) => {
        try { if (new URL(destination).origin === origin) return; } catch { /* Reject malformed URLs. */ }
        event.preventDefault();
      });
      window.on("closed", () => { if (dshPetSettings === window) dshPetSettings = undefined; });
      try { await window.loadURL(url); window.show(); } catch (error) { window.destroy(); throw error; }
    },
    openFolder: async path => { const error = await shell.openPath(path); if (error) throw new Error(error); },
    closeSettings: () => { if (dshPetSettings && !dshPetSettings.isDestroyed()) dshPetSettings.destroy(); dshPetSettings = undefined; },
  });
  desktopExtensions.register("dsh-pet", {
    status: () => manager.status(), action: action => manager.action(action), preferences: value => manager.setPreferences(value),
    log: () => manager.log(),
    restore: () => manager.restore(), dispose: () => manager.dispose(),
  });
  desktopExtensions.restore("dsh-pet");
}

function bindDesktopExtensionsIpc(): void {
  for (const channel of ["pi:dsh-pet-status", "pi:dsh-pet-action", "pi:dsh-pet-preferences", "pi:desktop-extension-list",
    "pi:desktop-extension-action", "pi:desktop-extension-preferences"]) ipcMain.removeHandler(channel);
  ipcMain.handle("pi:desktop-extension-list", event => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.list();
  });
  ipcMain.handle("pi:desktop-extension-action", (event, id: unknown, action: unknown) => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.action(id, action);
  });
  ipcMain.handle("pi:desktop-extension-preferences", (event, id: unknown, value: unknown) => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.preferences(id, value);
  });
  ipcMain.handle("pi:dsh-pet-status", event => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.status("dsh-pet");
  });
  ipcMain.handle("pi:dsh-pet-action", (event, action: unknown) => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.action("dsh-pet", action);
  });
  ipcMain.handle("pi:dsh-pet-preferences", (event, value: unknown) => {
    if (!isTrustedMainWindowSender(event)) throw new Error("Untrusted desktop extension request");
    return desktopExtensions.preferences("dsh-pet", value);
  });
}

async function stopDesktopExtensions(): Promise<void> {
  dshMeme = undefined;
  const results = await desktopExtensions.dispose();
  const errors = results.filter(result => result.status === "rejected").map(result => result.reason as unknown);
  if (errors.length) throw new AggregateError(errors, "Desktop extension shutdown failed");
}

function isTrustedCompanionWindowSender(event: IpcMainInvokeEvent): boolean {
  return Boolean(
    serverUrl
    && companionWindow
    && !companionWindow.isDestroyed()
    && event.sender === companionWindow.webContents
    && event.senderFrame
    && event.senderFrame === event.sender.mainFrame
    && isAllowedAppUrl(event.senderFrame.url, serverUrl.origin),
  );
}

function isTrustedCompanionSurfaceSender(event: IpcMainInvokeEvent): boolean {
  return isTrustedCompanionWindowSender(event) || Boolean(
    serverUrl
    && event.senderFrame
    && event.senderFrame === event.sender.mainFrame
    && isAllowedAppUrl(event.senderFrame.url, serverUrl.origin)
    && [companionBubbleWindow, companionPanelWindow].some((window) => (
      window && !window.isDestroyed() && event.sender === window.webContents
    )),
  );
}

function resolveExistingRendererPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || !isAbsolute(value)) return null;
  const target = resolve(value);
  return existsSync(target) ? target : null;
}

function registerFileShellHandlers(): void {
  registerVaultHandlers({
    owner: event => isTrustedMainWindowSender(event) ? mainWindow : null,
    fill: async id => { if (!desktopBrowserManager) throw new Error("Browser unavailable"); await desktopBrowserManager.fillCredential(id); },
    release: async () => { await desktopBrowserManager?.releaseCredentials(); },
    changed: () => desktopBrowserManager?.refreshCredentialState(),
  });
  registerQuickAccessHandlers({
    owner: event => isTrustedMainWindowSender(event) ? mainWindow
      : isTrustedCompanionSurfaceSender(event) && event.sender === companionPanelWindow?.webContents ? companionPanelWindow : null,
    windows: () => [mainWindow, companionPanelWindow].filter((window): window is BrowserWindow => Boolean(window && !window.isDestroyed())),
    nativeDialog: async (owner, task) => {
      const isPanel = owner === companionPanelWindow;
      if (isPanel) companionPanelNativeDialogDepth++;
      try { return await task(); }
      finally {
        if (isPanel) companionPanelNativeDialogDepth--;
      }
    },
  });
  const launcher = new SystemLauncher();
  for (const channel of ["pi:launcher-list", "pi:launcher-open"]) ipcMain.removeHandler(channel);
  ipcMain.handle("pi:launcher-list", (event, refresh: unknown) => {
    if (!isTrustedMainWindowSender(event) && !isTrustedCompanionSurfaceSender(event)) throw new Error("Untrusted launcher request");
    return launcher.list(refresh === true);
  });
  ipcMain.handle("pi:launcher-open", (event, id: unknown) => {
    if (!isTrustedMainWindowSender(event) && !isTrustedCompanionSurfaceSender(event)) throw new Error("Untrusted launcher request");
    return launcher.open(id);
  });
  // App-owned main frames only; third-party browser tabs never receive this bridge.
  for (const channel of ["pi:clipboard-read", "pi:clipboard-write", "pi:harmony-media-copy"]) ipcMain.removeHandler(channel);
  ipcMain.handle("pi:harmony-media-copy", async (event, value: unknown) => {
    if ((!isTrustedMainWindowSender(event) && !harmonyWindows?.trustedMirror(event)) || !serverUrl || !applicationToken || !mainWindow) throw new Error("Untrusted Harmony clipboard request");
    const response = await fetch(new URL("/api/harmony/media", serverUrl), {
      headers: { [DESKTOP_TOKEN_HEADER]: applicationToken }, signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error("Harmony media storage is unavailable");
    const { storage } = await response.json() as { storage: { screenshotDirectory: string; recordingDirectory: string } };
    await copyHarmonyMedia(value, storage, {
      writeImage: async (png) => {
        const picture = nativeImage.createFromBuffer(png);
        if (picture.isEmpty()) throw new Error("Invalid Harmony screenshot");
        await clipboard.write([new ClipboardItem({ "image/png": new Blob([Uint8Array.from(picture.toPNG())], { type: "image/png" }) })]);
      },
      writeFile: async (path) => {
        if (process.platform === "win32") {
          const native = clipboardController?.runtime.native;
          if (!native || !mainWindow || mainWindow.isDestroyed()) throw new Error("Native file clipboard is unavailable");
          native.writeFiles([path], mainWindow);
        } else if (process.platform === "linux") {
          await clipboard.write([new ClipboardItem({ "text/uri-list": `${pathToFileURL(path).href}\r\n` })]);
        } else throw new Error("File clipboard is unavailable on this platform");
      },
    });
  });
  ipcMain.handle("pi:clipboard-read", async (event, image: unknown) => {
    if (!isTrustedMainWindowSender(event) && !isTrustedCompanionSurfaceSender(event)) throw new Error("Untrusted clipboard request");
    if (image === true) {
      const items = await clipboard.read();
      const imageType = items.some(item => item.types.includes("image/png")) ? "image/png" : "image/jpeg";
      const item = items.find(item => item.types.includes(imageType));
      if (!item) return null;
      const value = nativeImage.createFromBuffer(Buffer.from(await (await item.getType(imageType)).arrayBuffer()));
      return value.isEmpty() ? null : value.toDataURL();
    }
    return clipboard.readText();
  });
  ipcMain.handle("pi:clipboard-write", async (event, value: unknown, image: unknown) => {
    if (!isTrustedMainWindowSender(event) && !isTrustedCompanionSurfaceSender(event) && !(image !== true && harmonyWindows?.trustedMirror(event))) throw new Error("Untrusted clipboard request");
    if (image === true && value instanceof Uint8Array) {
      validateClipboardPng(value);
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([Uint8Array.from(value)], { type: "image/png" }) })]);
      return;
    }
    if (typeof value !== "string" || value.length > 12 * 1024 * 1024) throw new Error("Invalid clipboard content");
    if (image === true) {
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(value)) throw new Error("Invalid clipboard image");
      const picture = nativeImage.createFromDataURL(value);
      if (picture.isEmpty()) throw new Error("Invalid clipboard image");
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([Uint8Array.from(picture.toPNG())], { type: "image/png" }) })]);
    } else await clipboard.writeText(value);
  });
  ipcMain.removeHandler(REVEAL_PATH_CHANNEL);
  ipcMain.removeHandler(OPEN_PATH_CHANNEL);

  ipcMain.handle(REVEAL_PATH_CHANNEL, async (event, requestedPath: unknown): Promise<boolean> => {
    if (!isTrustedMainWindowSender(event) && !await harmonyWindows?.trustedMediaFile(event, requestedPath).catch(() => false)) {
      logger?.warn("Blocked reveal-path request from an untrusted renderer");
      return false;
    }
    const target = resolveExistingRendererPath(requestedPath);
    if (!target) return false;
    try {
      if (statSync(target).isDirectory()) {
        return (await shell.openPath(target)) === "";
      }
      shell.showItemInFolder(target);
      return true;
    } catch (error) {
      logger?.warn("Unable to reveal local path", error);
      return false;
    }
  });

  ipcMain.handle(OPEN_PATH_CHANNEL, async (event, requestedPath: unknown): Promise<boolean> => {
    if (!isTrustedMainWindowSender(event) && !await harmonyWindows?.trustedMediaFile(event, requestedPath).catch(() => false)) {
      logger?.warn("Blocked open-path request from an untrusted renderer");
      return false;
    }
    const target = resolveExistingRendererPath(requestedPath);
    if (!target) return false;
    try {
      return (await shell.openPath(target)) === "";
    } catch (error) {
      logger?.warn("Unable to open local path", error);
      return false;
    }
  });
}

function registerDirectoryPickerHandler(): void {
  ipcMain.removeHandler(DIRECTORY_PICKER_CHANNEL);
  ipcMain.removeHandler(SPEECH_PACK_DIRECTORY_PICKER_CHANNEL);
  ipcMain.handle(DIRECTORY_PICKER_CHANNEL, async (event): Promise<string | null> => {
    if (!isTrustedMainWindowSender(event)) {
      logger?.warn("Blocked directory picker request from an untrusted renderer");
      return null;
    }
    const ownerWindow = mainWindow;
    if (!ownerWindow || ownerWindow.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(ownerWindow, {
      title: app.getLocale().toLowerCase().startsWith("zh") ? "选择项目文件夹" : "Select project folder",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle(
    SPEECH_PACK_DIRECTORY_PICKER_CHANNEL,
    async (event, requestedDefaultPath: unknown): Promise<string | null> => {
      if (!isTrustedMainWindowSender(event)) {
        logger?.warn("Blocked speech pack directory picker request from an untrusted renderer");
        return null;
      }
      const ownerWindow = mainWindow;
      if (!ownerWindow || ownerWindow.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(ownerWindow, {
        title: app.getLocale().toLowerCase().startsWith("zh") ? "选择语音包文件夹" : "Select speech pack folder",
        properties: ["openDirectory", "createDirectory"],
        ...(typeof requestedDefaultPath === "string" && requestedDefaultPath.trim()
          ? { defaultPath: resolve(requestedDefaultPath) }
          : {}),
      });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
  );
}

type AgentDataDirectoryInfo = {
  currentDirectory: string;
  defaultDirectory: string;
  desktopDirectory: string;
  configuredBy: "default" | "settings" | "environment";
  environmentOverride: boolean;
  portableRuntimeDirectory?: string;
};

type AgentDataDirectoryApplyResult = {
  ok: boolean;
  code?: "busy" | "environment-override" | "invalid-path" | "same-path" | "overlapping-path" | "installation-path" | "target-not-empty" | "migration-failed" | "persist-failed";
  error?: string;
  sourceDirectory?: string;
  currentDirectory?: string;
};

function currentAgentDataDirectoryInfo(): AgentDataDirectoryInfo {
  if (!piAgentDirectoryPath) throw new Error("Pi data directory is unavailable before desktop startup completes.");
  const environmentOverride = Boolean(process.env[PI_AGENT_DIRECTORY_ENV]?.trim());
  const configuredBySettings = readPiAgentDirectory(app.getPath("userData"), logger!);
  return {
    currentDirectory: piAgentDirectoryPath,
    defaultDirectory: defaultPiAgentDirectory(),
    desktopDirectory: app.getPath("userData"),
    configuredBy: environmentOverride ? "environment" : configuredBySettings ? "settings" : "default",
    environmentOverride,
    ...(process.env.PORTABLE_EXECUTABLE_FILE ? { portableRuntimeDirectory: dirname(process.execPath) } : {}),
  };
}

async function suspendAgentRuntimeForDataMigration(): Promise<void> {
  await stopDesktopExtensions();
  await requestHarmonyEmergencyStop("agent_data_directory_migration");
  const activeServer = server;
  server = undefined;
  serverUrl = undefined;
  await activeServer?.stop();
}

async function restoreAgentRuntimeAfterDataMigrationFailure(
  sourceDirectory: string,
): Promise<void> {
  if (!logger) return;
  piAgentDirectoryPath = sourceDirectory;
  const restoredRuntime = createStandaloneForProfile("normal");
  server = restoredRuntime.instance;
  try {
    const restoredUrl = await restoredRuntime.instance.start();
    serverUrl = restoredUrl;
    activateStandaloneProfile("normal", restoredRuntime.dataDirectory, restoredUrl);
    initializeDshPet();
    initializeDshMeme();
    if (mainWindow && !mainWindow.isDestroyed()) {
      let rendererOrigin: string | undefined;
      try {
        rendererOrigin = new URL(mainWindow.webContents.getURL()).origin;
      } catch {
        // A startup/data URL has no reusable application origin.
      }
      if (rendererOrigin !== restoredUrl.origin) {
        await loadApplicationWindow(mainWindow, restoredUrl, logger);
      } else {
        logger.info("Kept the Settings renderer open after migration recovery", {
          origin: restoredUrl.origin,
        });
      }
    }
    logger.info("Restored the original Pi data directory after migration failure", {
      sourceDirectory,
    });
  } catch (error) {
    server = undefined;
    serverUrl = undefined;
    logger.error("Unable to restore the original Pi runtime after migration failure", error);
    // The persisted setting still points at the source directory. A clean
    // relaunch is the final recovery path if the in-process restart fails.
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 250).unref();
    throw error;
  }
}

function registerAgentDataDirectoryHandlers(): void {
  ipcMain.removeHandler("pi:restart-for-data-import");
  ipcMain.handle("pi:restart-for-data-import", async (event): Promise<boolean> => {
    if (!isTrustedMainWindowSender(event) || !piAgentDirectoryPath) return false;
    if (!existsSync(join(`${piAgentDirectoryPath}.piora-transfer`, "pending.json"))) return false;
    await suspendAgentRuntimeForDataMigration();
    setTimeout(() => { app.relaunch(); app.quit(); }, 250).unref();
    return true;
  });
  ipcMain.removeHandler(AGENT_DATA_DIRECTORY_GET_CHANNEL);
  ipcMain.removeHandler(AGENT_DATA_DIRECTORY_PICKER_CHANNEL);
  ipcMain.removeHandler(AGENT_DATA_DIRECTORY_APPLY_CHANNEL);

  ipcMain.handle(AGENT_DATA_DIRECTORY_GET_CHANNEL, (event): AgentDataDirectoryInfo | null => {
    if (!isTrustedMainWindowSender(event)) return null;
    return currentAgentDataDirectoryInfo();
  });

  ipcMain.handle(
    AGENT_DATA_DIRECTORY_PICKER_CHANNEL,
    async (event, requestedDefaultPath: unknown): Promise<string | null> => {
      if (!isTrustedMainWindowSender(event)) return null;
      const ownerWindow = mainWindow;
      if (!ownerWindow || ownerWindow.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(ownerWindow, {
        title: app.getLocale().toLowerCase().startsWith("zh") ? "选择 Pi 数据文件夹" : "Select Pi data folder",
        properties: ["openDirectory", "createDirectory"],
        ...(typeof requestedDefaultPath === "string" && requestedDefaultPath.trim()
          ? { defaultPath: resolve(requestedDefaultPath) }
          : {}),
      });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
  );

  ipcMain.handle(
    AGENT_DATA_DIRECTORY_APPLY_CHANNEL,
    async (event, request: unknown): Promise<AgentDataDirectoryApplyResult> => {
      if (!isTrustedMainWindowSender(event) || !logger || !piAgentDirectoryPath) {
        return { ok: false, code: "invalid-path" };
      }
      if (process.env[PI_AGENT_DIRECTORY_ENV]?.trim()) {
        return { ok: false, code: "environment-override" };
      }
      if (runningTaskCount > 0) return { ok: false, code: "busy" };
      if (!request || typeof request !== "object") return { ok: false, code: "invalid-path" };
      const candidate = request as { directory?: unknown; migrate?: unknown };
      if (typeof candidate.directory !== "string" || typeof candidate.migrate !== "boolean") {
        return { ok: false, code: "invalid-path" };
      }

      const sourceDirectory = piAgentDirectoryPath;
      let runtimeSuspended = false;
      try {
        const targetDirectory = validateAgentDataDirectory(
          candidate.directory,
          sourceDirectory,
          app.getPath("home"),
          app.isPackaged ? dirname(process.execPath) : undefined,
        );
        await preflightAgentDataDirectoryChange({
          targetDirectory,
          migrate: candidate.migrate,
        });
        runtimeSuspended = true;
        await suspendAgentRuntimeForDataMigration();
        await prepareAgentDataDirectoryChange({
          currentDirectory: sourceDirectory,
          targetDirectory,
          migrate: candidate.migrate,
        });
        const persisted = writePiAgentDirectory(
          app.getPath("userData"),
          targetDirectory === defaultPiAgentDirectory() ? null : targetDirectory,
          logger,
        );
        if (!persisted) {
          await restoreAgentRuntimeAfterDataMigrationFailure(sourceDirectory);
          runtimeSuspended = false;
          return { ok: false, code: "persist-failed" };
        }

        logger.info("Pi data directory change is ready; restarting Piora", {
          sourceDirectory,
          targetDirectory,
          migrated: candidate.migrate,
        });
        piAgentDirectoryPath = targetDirectory;
        setTimeout(() => {
          app.relaunch();
          app.quit();
        }, 250).unref();
        return {
          ok: true,
          currentDirectory: targetDirectory,
          ...(candidate.migrate ? { sourceDirectory } : {}),
        };
      } catch (error) {
        logger.warn("Unable to change the Pi data directory", error);
        if (runtimeSuspended) {
          try {
            await restoreAgentRuntimeAfterDataMigrationFailure(sourceDirectory);
          } catch (restoreError) {
            logger.error("Pi data migration rollback requires an application relaunch", restoreError);
          }
        }
        if (error instanceof AgentDataDirectoryError) {
          return { ok: false, code: error.code, error: error.message };
        }
        return { ok: false, code: "migration-failed", error: error instanceof Error ? error.message : String(error) };
      }
    },
  );
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveConfiguredPath(value: string): string {
  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}

function resolveStandaloneServerEntry(): string {
  const configuredEntry = process.env.PI_DESKTOP_SERVER_ENTRY?.trim();
  if (configuredEntry) {
    const resolvedEntry = resolveConfiguredPath(configuredEntry);
    if (!isFile(resolvedEntry)) {
      throw new Error(`PI_DESKTOP_SERVER_ENTRY is not a file: ${resolvedEntry}`);
    }
    return resolvedEntry;
  }

  const appPath = app.getAppPath();
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, "web", "server.js"),
        join(process.resourcesPath, "web", "server.cjs"),
      ]
    : [
        join(appPath, "..", ".next", "standalone", "server.js"),
        join(process.cwd(), ".next", "standalone", "server.js"),
        join(appPath, ".next", "standalone", "server.js"),
      ];

  const entry = candidates.find(isFile);
  if (entry) return entry;

  throw new Error(
    [
      "Next standalone output was not found.",
      "Create it in the release pipeline, or set PI_DESKTOP_SERVER_ENTRY to server.js.",
      `Checked: ${candidates.join(", ")}`,
    ].join(" "),
  );
}

function isAllowedAppUrl(rawUrl: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" && parsed.origin === allowedOrigin;
  } catch {
    return false;
  }
}

function openExternalUrl(rawUrl: string, log: Logger): void {
  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      || parsed.username
      || parsed.password
    ) {
      log.warn("Blocked unsupported external URL", { protocol: parsed.protocol });
      return;
    }

    void shell.openExternal(parsed.toString()).catch((error) => {
      log.warn("Unable to open external URL", error);
    });
  } catch (error) {
    log.warn("Blocked malformed external URL", error);
  }
}

function configureSession(runtimeSession: Session, origin: string, token: string): void {
  const applicationUrl = new URL(origin);
  const isAllowedOrigin = (rawOrigin: string | undefined): boolean => {
    if (!rawOrigin) return false;
    try {
      return new URL(rawOrigin).origin === origin;
    } catch {
      return false;
    }
  };

  runtimeSession.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin, details) => {
      if (!details.isMainFrame || !isAllowedOrigin(requestingOrigin)) return false;
      if (permission === "clipboard-sanitized-write") return true;
      // Voice input only needs the headset microphone. Keep camera and any
      // unknown media permission denied by default. Electron 45 reports screen
      // sharing as display-capture; Piora does not use getDisplayMedia, so that
      // permission stays denied rather than inheriting microphone access.
      return permission === "media" && details.mediaType === "audio";
    },
  );
  runtimeSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const requestingUrl = "requestingUrl" in details ? details.requestingUrl : undefined;
    const securityOrigin = "securityOrigin" in details ? details.securityOrigin : undefined;
    const rawOrigin = securityOrigin ?? requestingUrl;
    if (!details.isMainFrame || !isAllowedOrigin(rawOrigin)) {
      callback(false);
      return;
    }
    if (permission === "clipboard-sanitized-write") {
      callback(true);
      return;
    }
    const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
    callback(
      permission === "media"
      && Boolean(mediaTypes?.length)
      && mediaTypes?.every((mediaType) => mediaType === "audio") === true,
    );
  });

  // The token never enters renderer JavaScript. Electron injects it only for
  // requests to this exact loopback origin; the server can enforce it through
  // PI_DESKTOP_TOKEN without exposing credentials to the page.
  runtimeSession.webRequest.onBeforeSendHeaders(
    { urls: ["http://127.0.0.1/*", "ws://127.0.0.1/*"] },
    (details, callback) => {
      // Ignore renderer-supplied ownership claims, including alternate casing.
      // The desktop token alone also authenticates other windows in this partition.
      for (const key of Object.keys(details.requestHeaders)) {
        if (key.toLowerCase() === "x-piora-browser-owner") delete details.requestHeaders[key];
      }
      if (isDesktopApplicationTransportUrl(details.url, applicationUrl)) {
        details.requestHeaders[DESKTOP_TOKEN_HEADER] = token;
        if (details.method === "POST" && isAllowedOrigin(details.url)
          && /^\/api\/agent\/[^/]+\/browser-preview\/control$/.test(new URL(details.url).pathname)
          && mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()
          && details.webContentsId === mainWindow.webContents.id && details.frame
          && details.frame === mainWindow.webContents.mainFrame && isAllowedOrigin(details.frame.url)) {
          details.requestHeaders["X-Piora-Browser-Owner"] = token;
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    },
  );

  // A renderer ChunkLoadError alone loses the underlying Chromium/HTTP error.
  // Record only app asset paths, never request headers or application content.
  const assetFilter = { urls: [`${origin}/_next/static/*`, `${origin}/api/harmony/video*`] };
  runtimeSession.webRequest.onErrorOccurred(assetFilter, (details) => {
      logger?.error(new URL(details.url).pathname === "/api/harmony/video" ? "Harmony video request failed" : "Application asset request failed", {
      path: new URL(details.url).pathname,
      error: details.error,
      resourceType: details.resourceType,
    });
  });
  runtimeSession.webRequest.onCompleted(assetFilter, (details) => {
    if (details.statusCode < 400) return;
    logger?.error("Application asset returned an HTTP error", {
      path: new URL(details.url).pathname,
      statusCode: details.statusCode,
      resourceType: details.resourceType,
    });
  });
}

async function waitForDesktopDevelopmentServer(url: URL, token: string): Promise<void> {
  const readiness = await waitForDevelopmentPageAssets(url, {
    headers: { [DESKTOP_TOKEN_HEADER]: token },
    onProgress: progress => {
      recordStartupStage(progress.phase === "assets" ? "warming-development-assets" : "compiling-development-page");
      logger?.info("Development page startup progress", progress);
    },
  });
  logger?.info("Development page scripts and styles are ready", readiness);
}

function emitCompanionMotionState(direction: CompanionMotionDirection | null, dragEnded = false): void {
  if (!companionWindow || companionWindow.isDestroyed()) return;
  companionWindow.webContents.send(COMPANION_MOTION_STATE_CHANNEL, {
    moving: direction !== null,
    direction,
    ...(dragEnded ? { dragEnded: true } : {}),
  });
}

function positionCompanionBubble(petBounds?: Electron.Rectangle): void {
  try {
    if (!companionWindow || companionWindow.isDestroyed() || !companionBubbleWindow || companionBubbleWindow.isDestroyed()) return;
    const pet = petBounds ?? companionWindow.getBounds();
    if (!validCompanionRectangle(pet)) throw new RangeError("Invalid companion bubble anchor");
    const center = nativeCompanionPoint({ x: pet.x + pet.width / 2, y: pet.y });
    if (!center) throw new RangeError("Invalid companion bubble display point");
    const display = screen.getDisplayNearestPoint(center);
    const area = display.workArea;
    if (!validCompanionRectangle(area)) throw new RangeError("Invalid companion bubble work area");
    const x = Math.min(
      Math.max(Math.round(pet.x + pet.width / 2 - COMPANION_BUBBLE_WIDTH / 2), area.x),
      area.x + Math.max(0, area.width - COMPANION_BUBBLE_WIDTH),
    );
    const y = Math.max(area.y, pet.y - COMPANION_BUBBLE_HEIGHT + 16);
    const position = nativeCompanionPoint({ x, y });
    if (!position) throw new RangeError("Invalid companion bubble position");
    // Keep the speech surface on the exact same planned coordinates as the pet.
    // Reading getBounds() immediately after setPosition() can return the previous
    // native-window position on Windows and makes the bubble visibly trail.
    // setPosition reuses native dimensions, which round upwards on fractional
    // Windows DPI. Repeated moves then grow the bottom-aligned bubble down/right.
    companionBubbleWindow.setBounds({ ...position, width: COMPANION_BUBBLE_WIDTH, height: COMPANION_BUBBLE_HEIGHT }, false);
  } catch (error) {
    logger?.warn("Skipped companion bubble positioning", error);
  }
}

function stopCompanionWindowMotion(): boolean {
  companionMotionRevision += 1;
  if (companionMotionTimer) clearInterval(companionMotionTimer);
  companionMotionTimer = undefined;
  emitCompanionMotionState(null);
  return true;
}

function startCompanionWindowMotion(input: {
  distance: number;
  durationMs: number;
  direction?: CompanionMotionDirection;
  pattern?: CompanionMotionPattern;
  angleRadians?: number;
  curvature?: number;
  clockwise?: boolean;
}): { ok: boolean; direction?: CompanionMotionDirection; durationMs?: number } {
  try {
    if (!companionWindow || companionWindow.isDestroyed()) return { ok: false };
    const bounds = companionWindow.getBounds();
    if (!validCompanionRectangle(bounds)) return { ok: false };
    const center = nativeCompanionPoint({
      x: bounds.x + Math.round(bounds.width / 2),
      y: bounds.y + Math.round(bounds.height / 2),
    });
    if (!center) return { ok: false };
    const display = screen.getDisplayNearestPoint(center);
    if (!validCompanionRectangle(display.workArea)) return { ok: false };
    const movementArea = companionMovementArea(display.workArea, bounds, companionMovementAreaMode);
    // Manual placement outside the area is respected: never teleport back on an idle tick.
    if (companionMovementAreaMode !== "screen" && !isCompanionInsideArea(bounds, movementArea)) return { ok: false };
    const plan = planCompanionMotion(
      bounds,
      movementArea,
      input,
    );
    if (!plan) return { ok: false };

    stopCompanionWindowMotion();
    const revision = ++companionMotionRevision;
    const startedAt = Date.now();
    let facingDirection = plan.direction;
    emitCompanionMotionState(facingDirection);
    companionMotionTimer = setInterval(() => {
      try {
        if (revision !== companionMotionRevision || !companionWindow || companionWindow.isDestroyed()) {
          if (companionMotionTimer) clearInterval(companionMotionTimer);
          companionMotionTimer = undefined;
          return;
        }
        const elapsed = Date.now() - startedAt;
        const point = companionMotionPoint(plan, elapsed);
        const placed = companionWindowGuard?.place(point);
        if (!placed) { stopCompanionWindowMotion(); return; }
        const nextFacingDirection = companionFacingDirection(plan, elapsed, facingDirection);
        if (nextFacingDirection !== facingDirection) {
          facingDirection = nextFacingDirection;
          emitCompanionMotionState(facingDirection);
        }
        positionCompanionBubble(placed);
        if (elapsed < plan.durationMs) return;
        const finalPoint = companionMotionPoint(plan, plan.durationMs);
        const finalBounds = companionWindowGuard?.place(finalPoint);
        if (finalBounds) positionCompanionBubble(finalBounds);
        stopCompanionWindowMotion();
      } catch (error) {
        // Stop before notifying the renderer: even a destroyed webContents must
        // not leave an uncaught exception in this timer or a live motion loop.
        if (companionMotionTimer) clearInterval(companionMotionTimer);
        companionMotionTimer = undefined;
        companionMotionRevision += 1;
        logger?.warn("Stopped companion motion after a window error", error);
        try { emitCompanionMotionState(null); } catch { /* renderer already gone */ }
      }
    }, 16);
    companionMotionTimer.unref?.();
    return { ok: true, direction: plan.direction, durationMs: plan.durationMs };
  } catch (error) {
    logger?.warn("Unable to start companion motion", error);
    return { ok: false };
  }
}

function startCompanionWindowDrag(): boolean {
  if (!companionWindow || companionWindow.isDestroyed()) return false;
  stopCompanionWindowMotion();
  try {
    const startingBounds = companionWindow.getBounds();
    const workArea = screen.getDisplayMatching(startingBounds).workArea;
    companionDragState = {
      pointerStart: screen.getCursorScreenPoint(),
      startingBounds,
      workArea,
    };
    companionWindowGuard?.setDragging(true);
    return true;
  } catch (error) {
    companionDragState = undefined;
    logger?.warn("Unable to start companion drag", error);
    return false;
  }
}

function keepCompanionWindowDragAlive(): boolean {
  if (!companionDragState || !companionWindow || companionWindow.isDestroyed()) return false;
  companionWindowGuard?.setDragging(true);
  return true;
}

function updateCompanionWindowDrag(): boolean {
  if (!companionDragState || !companionWindow || companionWindow.isDestroyed()) return false;
  try {
    const pointer = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(pointer);
    const target = dragCompanionBounds(
      companionDragState.startingBounds,
      companionDragState.pointerStart,
      pointer,
      display.workArea,
    );
    const placed = companionWindowGuard?.placeDrag(target);
    if (placed) positionCompanionBubble(placed);
    return Boolean(placed);
  } catch (error) {
    companionWindowGuard?.setDragging(true);
    logger?.warn("Skipped companion drag move", error);
    return false;
  }
}

async function saveCompanionMovementArea(): Promise<void> {
  if (!serverUrl || !applicationToken) return;
  try {
    const response = await fetch(new URL("/api/companion/state", serverUrl), {
      method: "PATCH", headers: { [DESKTOP_TOKEN_HEADER]: applicationToken, "Content-Type": "application/json" },
      body: JSON.stringify({ movementArea: "screen" }), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) { logger?.warn("Unable to save companion movement area after drag", error); }
}

function finishCompanionWindowDrag(): boolean {
  const hadDrag = Boolean(companionDragState);
  if (companionDragState && companionMovementAreaMode === "bottom-right" && companionWindow && !companionWindow.isDestroyed()
    && companionDragLeavesArea(companionDragState.startingBounds, companionWindow.getBounds(), companionDragState.workArea)) {
    companionMovementAreaMode = "screen";
    void saveCompanionMovementArea();
  }
  companionDragState = undefined;
  if (!companionResize) companionWindowGuard?.setDragging(false);
  return hadDrag;
}

function getCompanionWindowPosition(): { x: number; y: number } {
  const saved = logger ? readCompanionWindowPosition(app.getPath("userData"), logger) : undefined;
  const display = saved
    ? screen.getDisplayNearestPoint(saved)
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const defaultX = area.x + area.width - COMPANION_COMPACT_WIDTH - 24;
  const defaultY = area.y + area.height - COMPANION_COMPACT_HEIGHT - 24;
  return {
    x: Math.min(Math.max(saved?.x ?? defaultX, area.x), area.x + Math.max(0, area.width - COMPANION_COMPACT_WIDTH)),
    y: Math.min(Math.max(saved?.y ?? defaultY, area.y), area.y + Math.max(0, area.height - COMPANION_COMPACT_HEIGHT)),
  };
}

function getNormalizedCompanionPosition(bounds: Electron.Rectangle): { x: number; y: number } {
  return { x: Math.round(bounds.x), y: Math.round(bounds.y) };
}

function setCompanionWindowExpanded(expanded: boolean): boolean {
  // Kept for compatibility with older renderers. Speech and task UI now live
  // in independent windows, so the pet hit box never changes size.
  void expanded;
  return Boolean(companionWindow && !companionWindow.isDestroyed());
}

function applyCompanionWindowAlwaysOnTop(window: BrowserWindow, alwaysOnTop: boolean): void {
  window.setAlwaysOnTop(alwaysOnTop, alwaysOnTop ? "screen-saver" : "normal");
  window.setVisibleOnAllWorkspaces(alwaysOnTop, { visibleOnFullScreen: alwaysOnTop });
}

function setCompanionWindowAlwaysOnTop(alwaysOnTop: boolean): boolean {
  companionAlwaysOnTop = alwaysOnTop;
  if (companionWindow && !companionWindow.isDestroyed()) {
    applyCompanionWindowAlwaysOnTop(companionWindow, alwaysOnTop);
  }
  if (companionBubbleWindow && !companionBubbleWindow.isDestroyed()) applyCompanionWindowAlwaysOnTop(companionBubbleWindow, alwaysOnTop);
  return true;
}

function resizeCompanion(scale: number, point?: Electron.Point): void {
  if (!companionWindow || companionWindow.isDestroyed()) return;
  companionScale = Math.max(0.5, Math.min(3, scale));
  companionWindowGuard?.setSize({ width: Math.round(156 * companionScale), height: Math.round(184 * companionScale) }, point);
  positionCompanionBubble();
}

function createCompanionWindow(url: URL, log: Logger): BrowserWindow {
  companionScale = readCompanionScale(app.getPath("userData"), log);
  const position = getCompanionWindowPosition();
  const window = new BrowserWindow({
    ...position,
    width: Math.round(COMPANION_COMPACT_WIDTH * companionScale),
    height: Math.round(COMPANION_COMPACT_HEIGHT * companionScale),
    show: false,
    frame: false,
    transparent: true,
    backgroundMaterial: "none",
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: companionAlwaysOnTop,
    backgroundColor: "#00000000",
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, "preload.js"),
      partition: DESKTOP_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !app.isPackaged || process.env.PI_DESKTOP_DEVTOOLS === "1",
    },
  });

  installRendererDiagnostics(window, "Companion", log);
  protectTransparentCompanion(window);
  companionWindowGuard = guardCompanionWindow(window, screen, { width: Math.round(156 * companionScale), height: Math.round(184 * companionScale) }, Date.now,
    error => logger?.warn("Skipped companion window update", error),
    () => {
      if (!companionDragState && !companionResize) return;
      companionDragState = undefined;
      companionResize = undefined;
      emitCompanionMotionState(null, true);
    });
  window.webContents.setZoomFactor(1);
  void window.webContents.setVisualZoomLevelLimits(1, 1);

  applyCompanionWindowAlwaysOnTop(window, companionAlwaysOnTop);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, requestedUrl) => {
    if (!isAllowedAppUrl(requestedUrl, url.origin)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, requestedUrl) => {
    if (!isAllowedAppUrl(requestedUrl, url.origin)) event.preventDefault();
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.on("context-menu", () => {
    if (window.isDestroyed()) return;
    Menu.buildFromTemplate([
      { label: brandText("打开 Piora"), click: () => { focusMainWindow(undefined, "menu"); } },
      { label: "打开随身舱", click: () => { showCompanionPanel(); } },
      { label: "恢复默认大小", click: () => { resizeCompanion(1); if (logger) writeCompanionScale(app.getPath("userData"), 1, logger); } },
      { label: "桌宠设置", click: () => { focusMainWindow("companion-settings"); } },
      { type: "separator" },
      {
        label: "隐藏桌宠",
        click: () => {
          closeCompanionWindow();
          mainWindow?.webContents.send("pi:menu-action", "hide-companion");
        },
      },
    ]).popup({ window });
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (isMainFrame) log.error("Companion page failed to load", { errorCode, errorDescription, validatedUrl });
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    log.error("Companion renderer exited", details);
    if (companionWindow === window) {
      stopCompanionWindowMotion();
      companionDragState = undefined;
      companionWindow = null;
      window.destroy();
    }
  });
  window.once("ready-to-show", () => {
    if (companionWindow === window && companionShouldBeVisible) {
      companionWindowGuard?.sync();
      window.showInactive();
    }
  });
  window.on("move", () => {
    // Programmatic motion and pointer dragging already position both native
    // windows from one coordinate snapshot. Do not race that update with a
    // delayed Windows `move` event carrying an older pet position.
    if (!companionMotionTimer && !companionDragState) positionCompanionBubble();
    if (companionMoveTimer) clearTimeout(companionMoveTimer);
    companionMoveTimer = setTimeout(() => {
      if (!companionWindow || companionWindow.isDestroyed() || !logger) return;
      writeCompanionWindowPosition(
        app.getPath("userData"),
        getNormalizedCompanionPosition(companionWindow.getBounds()),
        logger,
      );
    }, 180);
  });
  window.on("closed", () => {
    if (companionMoveTimer) clearTimeout(companionMoveTimer);
    companionMoveTimer = undefined;
    if (companionWindow === window) {
      companionResize = undefined;
      companionWindowGuard = undefined;
      stopCompanionWindowMotion();
      companionDragState = undefined;
      companionWindow = null;
    }
  });
  void window.loadURL(new URL("/desktop-pet", url).toString());
  return window;
}

function createCompanionBubbleWindow(url: URL, log: Logger): BrowserWindow {
  const window = new BrowserWindow({
    width: COMPANION_BUBBLE_WIDTH,
    height: COMPANION_BUBBLE_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundMaterial: "none",
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    alwaysOnTop: companionAlwaysOnTop,
    backgroundColor: "#00000000",
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, "preload.js"), partition: DESKTOP_PARTITION, sandbox: true,
      contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, safeDialogs: true,
      devTools: !app.isPackaged,
    },
  });
  installRendererDiagnostics(window, "Companion", log);
  protectTransparentCompanion(window);
  applyCompanionWindowAlwaysOnTop(window, companionAlwaysOnTop);
  companionBubbleGuard = guardCompanionWindow(window, screen, { width: COMPANION_BUBBLE_WIDTH, height: COMPANION_BUBBLE_HEIGHT });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, requestedUrl) => { if (!isAllowedAppUrl(requestedUrl, url.origin)) event.preventDefault(); });
  window.on("closed", () => {
    if (companionBubbleWindow === window) { companionBubbleWindow = null; companionBubbleGuard = undefined; }
  });
  void window.loadURL(new URL("/desktop-companion-bubble", url).toString());
  return window;
}

function createCompanionPanelWindow(url: URL, log: Logger, initialTool?: "clipboard"): BrowserWindow {
  companionPanelKeepVisibleUntilClose = false;
  const userDataDirectory = app.getPath("userData");
  const window = new BrowserWindow({
    ...companionPanelSizeOptions(userDataDirectory, screen.getPrimaryDisplay().workArea, log),
    focusable: true,
    show: false,
    title: brandText("Piora 随身舱"),
    backgroundColor: "#f8f3ed",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.js"), partition: DESKTOP_PARTITION, sandbox: true,
      contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, safeDialogs: true,
      devTools: !app.isPackaged,
    },
  });
  trackCompanionPanelSize(window, userDataDirectory, log);
  installRendererDiagnostics(window, "Companion", log);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, requestedUrl) => { if (!isAllowedAppUrl(requestedUrl, url.origin)) event.preventDefault(); });
  window.once("ready-to-show", () => {
    revealCompanionPanel(window);
  });
  window.on("blur", () => {
    if (!companionPanelKeepVisibleUntilClose && companionPanelNativeDialogDepth === 0 && !window.isDestroyed() && window.isVisible()) window.hide();
  });
  window.on("maximize", () => { companionPanelKeepVisibleUntilClose = true; });
  window.on("unmaximize", () => { companionPanelKeepVisibleUntilClose = window.isFullScreen(); });
  window.on("enter-full-screen", () => { companionPanelKeepVisibleUntilClose = true; });
  window.on("leave-full-screen", () => { companionPanelKeepVisibleUntilClose = window.isMaximized(); });
  window.on("close", (event) => {
    if (quitRequested || shutdownComplete) return;
    event.preventDefault();
    companionPanelKeepVisibleUntilClose = false;
    window.hide();
  });
  window.on("closed", () => {
    companionPanelKeepVisibleUntilClose = false;
    if (companionPanelWindow === window) companionPanelWindow = null;
  });
  void window.loadURL(new URL(initialTool === "clipboard" ? "/desktop-companion-panel?tool=clipboard" : "/desktop-companion-panel", url).toString());
  return window;
}

function revealCompanionPanel(window: BrowserWindow): void {
  if (window.isDestroyed() || quitRequested || shutdownComplete) return;
  const minimized = window.isMinimized();
  const reopening = minimized || !window.isVisible();
  if (minimized) window.restore();
  if (reopening) {
    if (window.isFullScreen()) window.setFullScreen(false);
    if (window.isMaximized()) window.unmaximize();
  }
  companionPanelKeepVisibleUntilClose = true;
  window.show();
  window.focus();
}

function showCompanionPanel(initialTool?: "clipboard"): boolean {
  if (!serverUrl || !logger) return false;
  if (!companionPanelWindow || companionPanelWindow.isDestroyed()) {
    companionPanelWindow = createCompanionPanelWindow(serverUrl, logger, initialTool);
    return true;
  }
  revealCompanionPanel(companionPanelWindow);
  return true;
}

function toggleCompanionPanel(): boolean {
  if (
    companionPanelWindow
    && !companionPanelWindow.isDestroyed()
    && companionPanelWindow.isFocused()
  ) {
    companionPanelKeepVisibleUntilClose = false;
    companionPanelWindow.hide();
    return true;
  }
  return showCompanionPanel();
}

function syncCompanionPanelShortcut(): boolean {
  // Global bindings belong to the installed app while both editions run.
  // Dev keeps its ordinary focused-window/menu shortcuts available.
  if (desktopDevelopmentRuntime) return true;
  const next = toElectronAccelerator(keyboardShortcutBindings["companion.togglePanel"]);
  if (companionPanelShortcutAccelerator) {
    globalShortcut.unregister(companionPanelShortcutAccelerator);
    companionPanelShortcutAccelerator = undefined;
  }
  if (!next) return true;
  if (!globalShortcut.register(next, toggleCompanionPanel)) {
    logger?.warn("Unable to register companion panel shortcut", { accelerator: next });
    return false;
  }
  companionPanelShortcutAccelerator = next;
  return true;
}

function showCompanionWindow(): boolean {
  if (!serverUrl || !logger) return false;
  companionShouldBeVisible = true;
  if (!companionWindow || companionWindow.isDestroyed()) {
    companionWindow = createCompanionWindow(serverUrl, logger);
  }
  if (!companionBubbleWindow || companionBubbleWindow.isDestroyed()) {
    companionBubbleWindow = createCompanionBubbleWindow(serverUrl, logger);
  }
  companionWindow.showInactive();
  companionBubbleWindow.showInactive();
  positionCompanionBubble();
  updateTrayMenu();
  return true;
}

function closeCompanionWindow(): void {
  companionShouldBeVisible = false;
  if (!companionWindow || companionWindow.isDestroyed()) return;
  stopCompanionWindowMotion();
  companionDragState = undefined;
  if (logger) {
    writeCompanionWindowPosition(
      app.getPath("userData"),
      getNormalizedCompanionPosition(companionWindow.getBounds()),
      logger,
    );
  }
  companionWindow.destroy();
  companionWindow = null;
  if (companionBubbleWindow && !companionBubbleWindow.isDestroyed()) companionBubbleWindow.destroy();
  companionBubbleWindow = null;
  updateTrayMenu();
}

function focusMainWindow(action?: string, analyticsReason?: "manual_launch" | "shortcut" | "tray" | "menu"): boolean {
  if ((!mainWindow || mainWindow.isDestroyed()) && serverUrl && logger) {
    mainWindow = createMainWindow(serverUrl, logger);
  }
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (analyticsReason) desktopAnalytics?.opened(analyticsReason);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (action) mainWindow.webContents.send("pi:menu-action", action);
  return true;
}

function persistMainWindowState(window: BrowserWindow): void {
  if (!logger || window.isDestroyed()) return;
  const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds();
  writeMainWindowState(app.getPath("userData"), { ...bounds, maximized: window.isMaximized() }, logger);
}

function getInitialMainWindowState(log: Logger): { x?: number; y?: number; width: number; height: number; maximized: boolean } {
  const saved = readMainWindowState(app.getPath("userData"), log);
  if (!saved) return { width: 1440, height: 920, maximized: false };
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  const fitted = fitBoundsToVisibleDisplays(
    saved,
    screen.getAllDisplays().map((display) => display.workArea),
    primaryWorkArea,
    { width: 640, height: 480 },
  );
  return { ...fitted, maximized: saved.maximized };
}

function reconcileWindowToDisplays(window: BrowserWindow, minimumSize: { width: number; height: number }): void {
  if (window.isDestroyed()) return;
  const wasMaximized = window.isMaximized();
  const current = wasMaximized ? window.getNormalBounds() : window.getBounds();
  const fitted = fitBoundsToVisibleDisplays(
    current,
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
    minimumSize,
  );
  if (fitted === current) return;
  if (wasMaximized) window.unmaximize();
  window.setBounds(fitted);
  if (wasMaximized) window.maximize();
}

function handleDisplayConfigurationChanged(): void {
  if (mainWindow) reconcileWindowToDisplays(mainWindow, { width: 640, height: 480 });
  if (companionWindow && !companionWindow.isDestroyed()) {
    stopCompanionWindowMotion();
    const endedDrag = finishCompanionWindowDrag();
    const endedResize = Boolean(companionResize);
    companionResize = undefined;
    companionWindowGuard?.reset();
    companionWindowGuard?.sync();
    if (endedDrag || endedResize) emitCompanionMotionState(null, true);
    positionCompanionBubble();
  }
}

function installDisplayReconciliation(): void {
  screen.on("display-added", handleDisplayConfigurationChanged);
  screen.on("display-removed", handleDisplayConfigurationChanged);
  screen.on("display-metrics-changed", handleDisplayConfigurationChanged);
}

function removeDisplayReconciliation(): void {
  screen.removeListener("display-added", handleDisplayConfigurationChanged);
  screen.removeListener("display-removed", handleDisplayConfigurationChanged);
  screen.removeListener("display-metrics-changed", handleDisplayConfigurationChanged);
}

function installNativeContextMenu(window: BrowserWindow): void {
  window.webContents.on("context-menu", (_event, params) => {
    const template: MenuItemConstructorOptions[] = params.isEditable
      ? [
          { role: "undo" }, { role: "redo" }, { type: "separator" },
          { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
        ]
      : params.selectionText ? [{ role: "copy" }, { role: "selectAll" }] : [];
    if (template.length) Menu.buildFromTemplate(template).popup({ window });
  });
}

async function requestDesktopRestart(): Promise<void> {
  if (quitRequested || shutdownPromise || shutdownComplete || restartConfirmationPending) return;
  restartConfirmationPending = true;
  updateTrayMenu();
  try {
    if (runningTaskCount > 0) {
      const zh = applicationMenuLocale ? applicationMenuLocale === "zh-CN" : app.getLocale().toLowerCase().startsWith("zh");
      const options: MessageBoxOptions = {
        type: "question", title: brandText(zh ? "重启 Piora" : "Restart Piora"),
        message: zh ? "仍有任务运行中，确定重启？" : "Tasks are still running. Restart?",
        detail: zh ? "重启将中断当前任务。应用会先保存草稿并关闭本地服务。" : "Restarting interrupts running tasks. The app will save drafts and stop the local service first.",
        buttons: zh ? ["取消", "重启"] : ["Cancel", "Restart"], defaultId: 0, cancelId: 0,
      };
      const answer = await (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
      if (answer.response !== 1) return;
    }
    if (quitRequested || shutdownPromise || shutdownComplete) return;
    restartRequested = true;
    quitRequested = true;
    app.quit();
  } catch (error) {
    logger?.error("Unable to request desktop restart", error);
  } finally {
    restartConfirmationPending = false;
    updateTrayMenu();
  }
}

function updateTrayMenu(): void {
  const restartItem = applicationMenu?.getMenuItemById("app-menu-restart");
  if (restartItem) restartItem.enabled = !quitRequested && !restartConfirmationPending;
  if (!tray) return;
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  tray.setToolTip(runningTaskCount > 0 ? `${DESKTOP_DISPLAY_NAME} · ${runningTaskCount}` : DESKTOP_DISPLAY_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: isChinese ? brandText("显示 Piora") : brandText("Show Piora"), click: () => focusMainWindow(undefined, "menu") },
    { label: isChinese ? "新任务" : "New task", click: () => focusMainWindow("new-session", "menu") },
    { label: isChinese ? "打开随身舱" : "Open companion panel", click: () => showCompanionPanel() },
    {
      label: companionShouldBeVisible ? (isChinese ? "隐藏桌宠" : "Hide companion") : (isChinese ? "显示桌宠" : "Show companion"),
      click: () => mainWindow?.webContents.send("pi:menu-action", "toggle-companion"),
    },
    { label: isChinese ? `运行中任务：${runningTaskCount}` : `Running tasks: ${runningTaskCount}`, enabled: false },
    { type: "separator" },
    {
      label: isChinese ? brandText("重启 Piora") : brandText("Restart Piora"),
      enabled: !quitRequested && !restartConfirmationPending,
      click: () => { void requestDesktopRestart(); },
    },
    {
      label: isChinese ? brandText("彻底退出 Piora") : brandText("Quit Piora completely"),
      click: () => {
        quitRequested = true;
        app.quit();
      },
    },
  ]));
}

async function refreshTrayTaskCount(): Promise<number | undefined> {
  const url = serverUrl;
  if (!url || !applicationToken) return;
  try {
    const response = await fetch(new URL("/api/agent/running", url), {
      headers: { [DESKTOP_TOKEN_HEADER]: applicationToken }, signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return;
    const payload = await response.json() as { runningSessionIds?: unknown[] };
    if (url !== serverUrl || !Array.isArray(payload.runningSessionIds)) return;
    const next = payload.runningSessionIds.length;
    if (next !== runningTaskCount) { runningTaskCount = next; updateTrayMenu(); }
    return next;
  } catch { /* The next poll retries after transient server errors. */ }
}

function startTrayTaskPolling(): void {
  if (!tray || trayPollTimer || quitRequested) return;
  let pending = false;
  const poll = () => {
    if (pending) return;
    pending = true;
    void refreshTrayTaskCount().finally(() => { pending = false; });
  };
  trayPollTimer = setInterval(poll, 2_500);
  trayPollTimer.unref();
  poll();
}

function installTray(): void {
  if (tray) return;
  const candidates = [
    join(process.resourcesPath, process.platform === "win32" ? "tray-icon.ico" : "tray-icon.png"),
    join(process.resourcesPath, "tray-icon.ico"),
    join(process.resourcesPath, "tray-icon.png"),
    join(app.getAppPath(), "build", "icon.ico"),
    join(__dirname, "..", "build", "icon.ico"),
    process.execPath,
  ];
  const image = candidates.map((candidate) => nativeImage.createFromPath(candidate)).find((candidate) => !candidate.isEmpty());
  if (!image) {
    logger?.warn("Unable to load the system tray icon", { candidates });
    return;
  }
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.on("click", () => focusMainWindow(undefined, "tray"));
  tray.on("double-click", () => focusMainWindow(undefined, "tray"));
  updateTrayMenu();
  if (!desktopDevelopmentRuntime) startTrayTaskPolling();
}

function registerGlobalShortcutHandler(): void {
  ipcMain.removeHandler(GLOBAL_SHORTCUT_CHANNEL);
  ipcMain.handle(GLOBAL_SHORTCUT_CHANNEL, (event, enabled: unknown): boolean => {
    if (!isTrustedMainWindowSender(event) || typeof enabled !== "boolean") return false;
    if (desktopDevelopmentRuntime) return !enabled;
    globalShortcut.unregister("CommandOrControl+Alt+P");
    return !enabled || globalShortcut.register("CommandOrControl+Alt+P", () => focusMainWindow("new-session", "shortcut"));
  });
}

function registerRuntimeLogHandler(): void {
  ipcMain.removeHandler("pi:runtime-log-set");
  ipcMain.handle("pi:runtime-log-set", (event, input: unknown) => {
    if (!isTrustedMainWindowSender(event) || !logger) return { ok: false, error: "Unavailable" };
    try { return { ok: true, info: logger.configure(input) }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  });
  ipcMain.removeHandler("pi:runtime-log-get");
  ipcMain.handle("pi:runtime-log-get", (event) => {
    if (!isTrustedMainWindowSender(event) || !logger) return null;
    return logger.getState();
  });
}

function registerAutoLaunchHandlers(): void {
  const options = resolveDesktopLoginItemOptions({
    platform: process.platform,
    isPackaged: app.isPackaged,
    isSmokeTest: PORTABLE_SMOKE_TEST,
    executablePath: process.execPath,
    ...(process.env.PORTABLE_EXECUTABLE_FILE
      ? { portableExecutablePath: process.env.PORTABLE_EXECUTABLE_FILE }
      : {}),
  });
  const controller: DesktopLoginItemController = {
    getLoginItemSettings: (requestedOptions) => app.getLoginItemSettings(requestedOptions),
    setLoginItemSettings: (settings) => app.setLoginItemSettings(settings),
  };

  ipcMain.removeHandler(AUTO_LAUNCH_GET_CHANNEL);
  ipcMain.removeHandler(AUTO_LAUNCH_SET_CHANNEL);
  ipcMain.handle(AUTO_LAUNCH_GET_CHANNEL, (event): DesktopAutoLaunchState => {
    if (!isTrustedMainWindowSender(event)) return { supported: false, enabled: false };
    return readDesktopAutoLaunchState(controller, process.platform, options);
  });
  ipcMain.handle(AUTO_LAUNCH_SET_CHANNEL, (event, enabled: unknown): DesktopAutoLaunchState => {
    if (!isTrustedMainWindowSender(event) || typeof enabled !== "boolean") {
      return { supported: false, enabled: false };
    }
    const state = updateDesktopAutoLaunchState(controller, process.platform, options, enabled);
    if (state.error) logger?.warn("Unable to update auto-launch setting", { error: state.error });
    return state;
  });
}

function createStandaloneForProfile(profile: RuntimeProfile): {
  instance: StandaloneServer;
  dataDirectory: string;
} {
  process.env.PIORA_DESKTOP_USER_DATA_DIR = app.getPath("userData");
  if (!logger || !serverEntryPath || !serverHostEntryPath || !applicationToken || !piAgentDirectoryPath) {
    throw new Error("Desktop runtime is not ready for a profile switch");
  }
  const dataDirectory = runtimeProfileDataDirectory(app.getPath("userData"), profile);
  mkdirSync(dataDirectory, { recursive: true });
  const preferredPort = readPreferredServerPort(app.getPath("userData"), logger);
  const packagedRuntimeArchive = join(dirname(serverEntryPath), "runtime.asar");
  if (app.isPackaged && !existsSync(packagedRuntimeArchive)) {
    throw new Error(`Packaged web runtime archive is missing: ${packagedRuntimeArchive}`);
  }
  const instance = new StandaloneServer({
    serverEntry: serverEntryPath,
    serverHostEntry: serverHostEntryPath,
    runtimeRoot: app.isPackaged ? packagedRuntimeArchive : dirname(serverEntryPath),
    ...(app.isPackaged ? { nodePath: join(packagedRuntimeArchive, "node_modules") } : {}),
    homeDirectory: app.getPath("home"),
    agentDirectory: piAgentDirectoryPath,
    speechPacksDirectory: join(app.getPath("userData"), "speech-packs"),
    harmonyToolsDirectory: app.isPackaged
      ? join(process.resourcesPath, "harmony-tools")
      : join(app.getAppPath(), "..", "third_party", "harmony-tools", process.platform === "win32" ? "windows-x64" : process.platform),
    ...(process.platform === "win32" ? { winAppPath: app.isPackaged
      ? join(process.resourcesPath, "winappcli", "winapp.exe")
      : join(app.getAppPath(), "..", "node_modules", "@microsoft", "winappcli", "bin", "win-x64", "winapp.exe") } : {}),
    token: applicationToken,
    logger,
    runtimeProfile: profile,
    desktopDataDirectory: dataDirectory,
    onMessage: handleStandaloneMessage,
    ...(preferredPort === undefined ? {} : { preferredPort }),
    onProcessExit: () => {
      desktopBrowserManager?.failAgentRequests("Web server process exited");
    },
    onUnexpectedExit: handleUnexpectedServerExit,
  });
  return { instance, dataDirectory };
}

function activateStandaloneProfile(profile: RuntimeProfile, dataDirectory: string, nextUrl: URL): URL {
  if (!logger || !applicationToken) throw new Error("Desktop runtime is not ready to activate a profile");
  process.env.PIORA_RUNTIME_PROFILE = profile;
  process.env.PIORA_DESKTOP_DATA_DIR = dataDirectory;
  writePreferredServerPort(app.getPath("userData"), Number(nextUrl.port), logger);
  const runtimeSession = electronSession.fromPartition(DESKTOP_PARTITION, { cache: true });
  configureSession(runtimeSession, nextUrl.origin, applicationToken);
  return nextUrl;
}

async function requestHarmonyEmergencyStop(reason: string): Promise<void> {
  if (!serverUrl || !applicationToken) return;
  try {
    const response = await fetch(new URL("/api/harmony/action", serverUrl), {
      method: "POST",
      headers: {
        [DESKTOP_TOKEN_HEADER]: applicationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "emergency_stop", reason }),
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) logger?.warn("Harmony emergency stop was rejected during runtime shutdown", { status: response.status });
  } catch (error) {
    logger?.warn("Unable to request Harmony emergency stop during runtime shutdown", error);
  }
}

function registerHarmonyRuntimePickerHandler(): void {
  ipcMain.removeHandler(HARMONY_RUNTIME_PICKER_CHANNEL);
  ipcMain.handle(HARMONY_RUNTIME_PICKER_CHANNEL, async (event, kind: unknown): Promise<string | null> => {
    if (!isTrustedMainWindowSender(event)) return null;
    if (kind !== "sdk" && kind !== "hdc") return null;
    const ownerWindow = mainWindow;
    if (!ownerWindow || ownerWindow.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(ownerWindow, kind === "sdk"
      ? { title: "Select HarmonyOS SDK directory", properties: ["openDirectory"] }
      : {
          title: "Select hdc executable",
          properties: ["openFile"],
          ...(process.platform === "win32"
            ? { filters: [{ name: "Harmony Device Connector", extensions: ["exe"] }] }
            : {}),
        });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
}

function registerCompanionWindowHandlers(): void {
  ipcMain.removeHandler(COMPANION_VISIBILITY_CHANNEL);
  ipcMain.removeHandler(COMPANION_ALWAYS_ON_TOP_CHANNEL);
  ipcMain.removeHandler(COMPANION_LAYOUT_CHANNEL);
  ipcMain.removeHandler(COMPANION_MOTION_CHANNEL);
  ipcMain.removeHandler(COMPANION_HIT_TEST_CHANNEL);
  ipcMain.handle(COMPANION_VISIBILITY_CHANNEL, (event, visible: unknown): boolean => {
    if (!isTrustedCompletionNotificationSender(event) || typeof visible !== "boolean") return false;
    if (visible) return showCompanionWindow();
    closeCompanionWindow();
    return true;
  });

  ipcMain.handle(COMPANION_ALWAYS_ON_TOP_CHANNEL, (event, alwaysOnTop: unknown): boolean => {
    if (!isTrustedMainWindowSender(event) || typeof alwaysOnTop !== "boolean") return false;
    return setCompanionWindowAlwaysOnTop(alwaysOnTop);
  });

  ipcMain.handle(COMPANION_LAYOUT_CHANNEL, (event, expanded: unknown): boolean => {
    if (!isTrustedCompanionWindowSender(event) || typeof expanded !== "boolean") return false;
    return setCompanionWindowExpanded(expanded);
  });

  ipcMain.handle(COMPANION_MOTION_CHANNEL, (event, input: unknown) => {
    if (!isTrustedCompanionWindowSender(event) || !input || typeof input !== "object") {
      return { ok: false };
    }
    const request = input as Record<string, unknown>;
    if (request.kind === "stop") return { ok: stopCompanionWindowMotion() };
    if (request.kind === "drag-end") return { ok: finishCompanionWindowDrag() };
    if (request.kind === "drag-keepalive") return { ok: keepCompanionWindowDragAlive() };
    if (request.kind === "drag-start" || request.kind === "drag-move") {
      return {
        ok: request.kind === "drag-start"
          ? startCompanionWindowDrag()
          : updateCompanionWindowDrag(),
      };
    }
    if (request.kind !== "walk" || companionResize) return { ok: false };
    if (Date.now() - companionLastAutonomousMotionAt < 1_500) return { ok: false };
    companionLastAutonomousMotionAt = Date.now();
    const direction = request.direction === "left" || request.direction === "right"
      ? request.direction
      : undefined;
    const pattern = request.pattern === "line" || request.pattern === "arc" || request.pattern === "orbit"
      ? request.pattern
      : undefined;
    const distance = Number.isFinite(request.distance) ? Number(request.distance) : 120;
    const durationMs = Number.isFinite(request.durationMs) ? Number(request.durationMs) : 2_400;
    const angleRadians = Number.isFinite(request.angleRadians) ? Number(request.angleRadians) : undefined;
    const curvature = Number.isFinite(request.curvature) ? Number(request.curvature) : undefined;
    const clockwise = typeof request.clockwise === "boolean" ? request.clockwise : undefined;
    return startCompanionWindowMotion({
      distance,
      durationMs,
      ...(direction ? { direction } : {}),
      ...(pattern ? { pattern } : {}),
      ...(angleRadians !== undefined ? { angleRadians } : {}),
      ...(curvature !== undefined ? { curvature } : {}),
      ...(clockwise !== undefined ? { clockwise } : {}),
    });
  });

  ipcMain.handle(COMPANION_HIT_TEST_CHANNEL, (event, region: unknown): boolean => {
    if (event.sender === companionBubbleWindow?.webContents && isTrustedCompanionSurfaceSender(event)) {
      return companionBubbleGuard?.updateHitRegion(region) ?? false;
    }
    if (!isTrustedCompanionWindowSender(event) || !companionWindow || companionWindow.isDestroyed()) return false;
    return companionWindowGuard?.updateHitRegion(region) ?? false;
  });

  ipcMain.removeHandler("pi:companion-movement-area");
  ipcMain.handle("pi:companion-movement-area", (event, mode: unknown) => {
    if (!isTrustedCompanionWindowSender(event) || (mode !== "screen" && mode !== "bottom-right")) return false;
    if (mode === companionMovementAreaMode) return true;
    companionMovementAreaMode = mode;
    stopCompanionWindowMotion();
    if (mode === "bottom-right" && companionWindow && !companionWindow.isDestroyed()) {
      const bounds = companionWindow.getBounds();
      const display = screen.getDisplayMatching(bounds);
      const area = companionMovementArea(display.workArea, bounds, mode);
      companionWindowGuard?.place({ x: Math.round(area.x + (area.width - bounds.width) / 2), y: Math.round(area.y + (area.height - bounds.height) / 2) });
      positionCompanionBubble();
    }
    return true;
  });
  ipcMain.removeHandler("pi:companion-resize");
  ipcMain.handle("pi:companion-resize", (event, kind: unknown, corner: unknown) => {
    if (!isTrustedCompanionWindowSender(event) || !companionWindow) return false;
    if (kind === "start" && typeof corner === "string" && ["n", "e", "s", "w", "nw", "ne", "sw", "se"].includes(corner)) {
      stopCompanionWindowMotion(); finishCompanionWindowDrag();
      companionResize = { corner, point: screen.getCursorScreenPoint(), bounds: companionWindow.getBounds() };
      companionWindowGuard?.setDragging(true);
      return true;
    }
    if (kind === "end") {
      const hadResize = Boolean(companionResize);
      companionResize = undefined;
      if (hadResize && !companionDragState) companionWindowGuard?.setDragging(false);
      if (hadResize && logger) writeCompanionScale(app.getPath("userData"), companionScale, logger);
      return hadResize;
    }
    if (kind !== "move" || !companionResize) return false;
    const { point, bounds, corner: handle } = companionResize;
    const cursor = screen.getCursorScreenPoint();
    const sx = handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0;
    const sy = handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0;
    // The visible stage is 132 x 143 DIP inside the 156 x 184 window.
    const delta = ((cursor.x - point.x) * sx * 132 + (cursor.y - point.y) * sy * 143) / ((sx * 132) ** 2 + (sy * 143) ** 2);
    const scale = Math.max(0.5, Math.min(3, bounds.width / 156 + delta));
    companionWindowGuard?.setDragging(true);
    resizeCompanion(scale, { x: Math.round(bounds.x + (sx < 0 ? 144 : sx > 0 ? 12 : 78) * (bounds.width / 156 - scale)), y: Math.round(bounds.y + (sy < 0 ? 177 : sy > 0 ? 34 : 105.5) * (bounds.width / 156 - scale)) });
    return true;
  });
  ipcMain.removeHandler(COMPANION_ACTION_CHANNEL);
  ipcMain.handle(COMPANION_ACTION_CHANNEL, (event, action: unknown, target?: unknown): boolean => {
    if (!isTrustedCompletionNotificationSender(event) && !isTrustedCompanionSurfaceSender(event) || typeof action !== "string") return false;
    if (action === "open-session") {
      const id = sanitizeNotificationSessionId(target);
      if (!id || event.sender !== companionBubbleWindow?.webContents || !focusMainWindow() || !mainWindow || mainWindow.isDestroyed()) return false;
      sessionNavigation.open(id);
      return true;
    }
    if (action === "focus-main") return focusMainWindow(undefined, "menu");
    if (action === "open-settings") return focusMainWindow("companion-settings");
    if (action === "open-panel") return showCompanionPanel();
    if (action === "hide") {
      companionWindow?.hide();
      setTimeout(closeCompanionWindow, 0);
      mainWindow?.webContents.send("pi:menu-action", "hide-companion");
      return true;
    }
    return false;
  });
}

interface MainWindowShell {
  window: BrowserWindow;
  initialState: ReturnType<typeof getInitialMainWindowState>;
}

function createMainWindowShell(log: Logger): MainWindowShell {
  // Windows keeps native resize/minimize/maximize/close behavior, but places
  // those controls over the renderer-owned, Codex-style title strip. The full
  // native title and menu rows stay hidden; the installed Menu still owns
  // accelerators and supplies the popup submenus opened by the renderer.
  const integratedTitleBar = process.platform === "win32"
    ? {
        titleBarStyle: "hidden" as const,
        titleBarOverlay: {
          color: "#00000000",
          symbolColor: "#737373",
          height: DESKTOP_TITLE_BAR_HEIGHT,
        },
      }
    : process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const }
      : {};

  const initialState = getInitialMainWindowState(log);
  const window = new BrowserWindow({
    ...(initialState.x === undefined ? {} : { x: initialState.x }),
    ...(initialState.y === undefined ? {} : { y: initialState.y }),
    width: initialState.width,
    height: initialState.height,
    minWidth: 900,
    minHeight: 640,
    show: false,
    title: DESKTOP_DISPLAY_NAME,
    backgroundColor: STARTUP_SHELL_BACKGROUND,
    autoHideMenuBar: true,
    ...integratedTitleBar,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      partition: DESKTOP_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !app.isPackaged || process.env.PI_DESKTOP_DEVTOOLS === "1",
    },
  });

  installRendererDiagnostics(window, "Main", log);
  if (desktopDevelopmentRuntime) {
    // The renderer's document title otherwise replaces BrowserWindow.title.
    window.on("page-title-updated", event => { event.preventDefault(); window.setTitle(DESKTOP_DISPLAY_NAME); });
  }

  const scheduleWindowStateWrite = () => {
    if (mainWindowStateTimer) clearTimeout(mainWindowStateTimer);
    mainWindowStateTimer = setTimeout(() => persistMainWindowState(window), 180);
  };
  window.on("move", scheduleWindowStateWrite);
  window.on("resize", scheduleWindowStateWrite);
  window.on("maximize", scheduleWindowStateWrite);
  window.on("unmaximize", scheduleWindowStateWrite);
  window.on("close", (event) => {
    if (quitRequested || PORTABLE_SMOKE_TEST) return;
    event.preventDefault();
    window.hide();
  });
  window.on("closed", () => {
    if (mainWindowStateTimer) clearTimeout(mainWindowStateTimer);
    mainWindowStateTimer = undefined;
    if (mainWindow === window) mainWindow = null;
  });

  return { window, initialState };
}

function loadApplicationWindow(window: BrowserWindow, url: URL, log: Logger): Promise<void> {
  const allowedOrigin = url.origin;
  window.webContents.setWindowOpenHandler(({ url: requestedUrl }) => {
    if (!isAllowedAppUrl(requestedUrl, allowedOrigin)) {
      openExternalUrl(requestedUrl, log);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, requestedUrl) => {
    if (!isAllowedAppUrl(requestedUrl, allowedOrigin)) event.preventDefault();
  });

  window.webContents.on("will-redirect", (event, requestedUrl) => {
    if (!isAllowedAppUrl(requestedUrl, allowedOrigin)) event.preventDefault();
  });

  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  installNativeContextMenu(window);
  window.webContents.on("render-process-gone", (_event, details) => {
    log.error("Renderer process exited", details);
  });
  window.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (isMainFrame) {
        log.error("Application page failed to load", {
          errorCode,
          errorDescription,
          validatedUrl,
        });
      }
    },
  );

  return navigateToApplicationUrl(window, url, log);
}

function warmInitialModelCatalog(url: URL, token: string, log: Logger): void {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  void fetch(new URL("/api/models", url), {
    headers: { [DESKTOP_TOKEN_HEADER]: token },
    signal: controller.signal,
  }).then(async (response) => {
    const payload = await response.json().catch(() => ({})) as {
      modelList?: unknown[];
      modelError?: unknown;
      error?: unknown;
    };
    const modelCount = Array.isArray(payload.modelList) ? payload.modelList.length : 0;
    if (!response.ok || modelCount === 0) {
      log.warn("Initial model catalog warmup did not produce models", {
        status: response.status,
        modelCount,
        ...(typeof payload.error === "string" ? { error: payload.error.slice(0, 300) } : {}),
        ...(typeof payload.modelError === "string" ? { modelError: payload.modelError.slice(0, 300) } : {}),
      });
      return;
    }
    log.info("Initial model catalog is ready", {
      modelCount,
      elapsedMs: Date.now() - startedAt,
    });
  }).catch((error) => {
    if (controller.signal.aborted) {
      log.warn("Initial model catalog warmup timed out", { elapsedMs: Date.now() - startedAt });
      return;
    }
    log.warn("Initial model catalog warmup failed", error);
  }).finally(() => clearTimeout(timeout));
}

function createMainWindow(
  url: URL,
  log: Logger,
  { showWhenReady = true }: { showWhenReady?: boolean } = {},
): BrowserWindow {
  const { window, initialState } = createMainWindowShell(log);
  if (showWhenReady) window.once("ready-to-show", () => {
    if (initialState.maximized) window.maximize();
    window.show();
  });

  void loadApplicationWindow(window, url, log).catch((error) => {
    log.error("Unable to load the application page", error);
  });
  return window;
}

type SmokeRendererState = {
  readyState: string;
  rendererLoaded: boolean;
  preloadBridgeReady: boolean;
  appShellReady: boolean;
};

async function waitForSmokeRenderer(
  window: BrowserWindow,
  timeoutMs = 60_000,
): Promise<SmokeRendererState> {
  const deadline = Date.now() + timeoutMs;
  let lastFailure: unknown;

  while (Date.now() < deadline) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      throw new Error("Portable smoke-test renderer exited before becoming ready.");
    }

    try {
      const state = await window.webContents.executeJavaScript(
        `(() => ({
          readyState: document.readyState,
          rendererLoaded: document.readyState === "complete",
          preloadBridgeReady: Boolean(
            window.piDesktop
            && typeof window.piDesktop.platform === "string"
            && typeof window.piDesktop.onMenuAction === "function"
          ),
          appShellReady: Boolean(document.querySelector(".app-shell")),
        }))()`,
        true,
      ) as SmokeRendererState;

      if (state.rendererLoaded && state.preloadBridgeReady && state.appShellReady) return state;
      lastFailure = new Error(
        `Renderer incomplete (readyState=${state.readyState}, preload=${state.preloadBridgeReady}, shell=${state.appShellReady}).`,
      );
    } catch (error) {
      lastFailure = error;
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }

  throw new Error("Portable smoke-test renderer did not become ready in time.", {
    cause: lastFailure,
  });
}

function handleUnexpectedServerExit(exit: ServerExit): void {
  if (shutdownPromise || shutdownComplete) return;

  logger?.error("Web server stopped unexpectedly", exit);
  const chinese = app.getLocale().toLowerCase().startsWith("zh");
  const recovery = chinese
    ? "重新打开后，请先检查上次的终端命令。若任务涉及清理端口或停止进程，请先确认目标不是 Piora 本地服务，再恢复任务。"
    : "Check the last shell commands before resuming. If the task frees ports or stops processes, verify that the target is not the local Piora service.";
  const options: MessageBoxOptions = {
    type: "error" as const,
    title: brandText("Piora"),
    message: brandText(chinese ? "Piora 本地服务意外停止。" : "The local Piora service stopped unexpectedly."),
    detail: brandText(recovery) + (logger ? "\n\n" + logger.filePath : ""),
  };

  const notification = mainWindow
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
  void notification.finally(() => app.quit());
}

async function initializeDesktopAnalytics(load = () => import("./analytics-desktop.mjs")): Promise<void> {
  if (desktopAnalytics) return;
  try {
    const { startDesktopAnalytics } = await load();
    const collector = await startDesktopAnalytics(() => mainWindow, (code) => logger?.warn(code), piAgentDirectoryPath);
    if (quitRequested) collector?.stop();
    else desktopAnalytics = collector;
  } catch {
    logger?.warn("Organization analytics startup failed; application remains available");
  }
}

async function observeFirstComposer(window: BrowserWindow, origin: string, onReady: () => void): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !window.isDestroyed() && !quitRequested) {
    const contents = window.webContents;
    if (!isAllowedAppUrl(contents.getURL(), origin)) return;
    const ready = await contents.executeJavaScript(
      "Boolean(document.querySelector('.chat-composer-surface textarea:not([disabled])')?.getClientRects().length)",
      false,
    ).catch(() => false);
    if (ready) { onReady(); return; }
    await new Promise<void>(resolve => { setTimeout(resolve, 100).unref(); });
  }
}

async function startApplication(): Promise<void> {
  const startupStartedAt = Date.now();
  recordStartupStage("waiting-for-electron");
  await app.whenReady();
  app.setAppUserModelId(desktopDevelopmentRuntime ? "io.github.kexijiang.piora.dev" : "io.github.kexijiang.piora");

  logger ??= new FileLogger(app.getPath("userData"));
  logger.debug("Desktop runtime diagnostics", { versions: process.versions, platform: process.platform, arch: process.arch, packaged: app.isPackaged });
  logger.info("Starting Piora", {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
  });
  if (!desktopDevelopmentRuntime) installPortableDesktopShortcut(logger);
  // Protect the first navigation even if reading the saved proxy settings fails.
  await electronSession.fromPartition(DESKTOP_PARTITION, { cache: true }).setProxy({ mode: "direct" });
  recordStartupStage("clearing-web-cache");
  const developmentCacheCleanup = desktopDevelopmentRuntime ? clearObsoleteDesktopWebCaches(logger) : undefined;
  if (!developmentCacheCleanup) await clearObsoleteDesktopWebCaches(logger);

  recordStartupStage("preparing-agent-data");
  piAgentDirectoryPath = resolvePiAgentDirectory(logger);
  // The supervisor passes this path to the server. Mutating the desktop's
  // environment would lock settings and leak the old path across relaunches.
  logger.info("Using Pi data directory", { directory: piAgentDirectoryPath });

  // Show an app-owned shell immediately while the bundled Next.js service
  // starts in parallel. The same BrowserWindow is then navigated to the app,
  // avoiding the process and rendering cost of creating a second window.
  recordStartupStage("creating-startup-window");
  const startup = createParallelStartupWindow(logger, createMainWindowShell, PORTABLE_SMOKE_TEST);
  mainWindow = startup.window;
  installTray();
  void startup.ready.then((readyAt) => {
    logger?.info("Startup shell is visible", { elapsedMs: readyAt - startupStartedAt });
  });

  const token = desktopDevelopmentRuntime?.token ?? randomBytes(32).toString("base64url");
  recordStartupStage("starting-local-service");
  applicationToken = token;
  if (desktopDevelopmentRuntime) {
    if (!process.send || !process.connected) throw new Error("Desktop development requires the dev:desktop IPC launcher");
    process.on("message", (message) => {
      void handleStandaloneMessage(message).then((response) => {
        if (response && process.connected) process.send?.(response, () => {});
      }).catch((error) => logger?.warn("Development IPC request failed", error));
    });
    serverUrl = desktopDevelopmentRuntime.url;
    await Promise.all([waitForDesktopDevelopmentServer(serverUrl, token), developmentCacheCleanup]);
    if (quitRequested || !serverUrl || mainWindow.isDestroyed()) return;
    configureSession(electronSession.fromPartition(DESKTOP_PARTITION, { cache: true }), serverUrl.origin, token);
    logger.info("Authenticated development service is ready", { elapsedMs: Date.now() - startupStartedAt });
  } else {
    serverEntryPath = resolveStandaloneServerEntry();
    serverHostEntryPath = join(__dirname, "server-host.js");
    if (!existsSync(serverHostEntryPath)) {
      throw new Error(`Desktop server host was not found: ${serverHostEntryPath}`);
    }
    // Harmony tools run in the same desktop service as ordinary sessions.
    const initialRuntime = createStandaloneForProfile("normal");
    server = initialRuntime.instance;
    serverUrl = await server.start();
    if (quitRequested || !serverUrl || mainWindow.isDestroyed()) return;
    activateStandaloneProfile("normal", initialRuntime.dataDirectory, serverUrl);
    logger.info("Bundled service is ready", { elapsedMs: Date.now() - startupStartedAt });
  }
  recordStartupStage("local-service-ready");
  // Only the single-document path has to vacate the window before navigation.
  // The overlay fades after the application paints behind it.
  if (!startup.usesOverlay) startup.finish();
  await syncSavedDesktopNetworkProxy().catch(error => logger?.warn("Saved network proxy could not be applied at startup", error));
  warmInitialModelCatalog(serverUrl, token, logger);

  recordStartupStage("initializing-desktop-services");
  harmonyWindows = new HarmonyWindows({ origin: serverUrl, partition: DESKTOP_PARTITION, preload: join(__dirname, "preload.js"),
    main: () => mainWindow, trustedMain: isTrustedMainWindowSender,
    workbench: () => { focusMainWindow(); mainWindow?.webContents.send("pi:menu-action", "harmony-workbench"); },
    request: async <T>(path: string, body?: unknown): Promise<T> => {
      const response = await fetch(new URL(path, serverUrl!), { headers: { [DESKTOP_TOKEN_HEADER]: token, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), signal: AbortSignal.timeout(180_000) });
      const data = await response.json() as T & { error?: { message?: string } | string };
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : data.error?.message ?? `HTTP ${response.status}`);
      return data;
    },
  });
  registerCompletionNotificationHandler();
  registerCompanionWindowHandlers();
  registerAutoLaunchHandlers();
  registerRuntimeLogHandler();
  registerGlobalShortcutHandler();
  registerKeyboardShortcutHandler();
  registerNetworkProxyHandler();
  registerHarmonyRuntimePickerHandler();
  attachDesktopBrowserManager(mainWindow, logger);
  registerDirectoryPickerHandler();
  registerAgentDataDirectoryHandlers();

  // The renderer requests these during hydration, including smoke mode.
  installApplicationMenu();
  registerApplicationMenuPopupHandler();
  initializeDesktopUpdater(logger);

  if (PORTABLE_SMOKE_TEST) {
    const smokeMarker = process.env.PIORA_SMOKE_MARKER?.trim();
    if (!smokeMarker) {
      throw new Error("PIORA_SMOKE_MARKER is required in portable smoke-test mode.");
    }
    recordStartupStage("waiting-for-startup-handoff");
    await startup.finished;
    recordStartupStage("loading-main-window");
    await loadApplicationWindow(mainWindow, serverUrl, logger);
    startup.ensureVisible();
    const rendererState = await waitForSmokeRenderer(mainWindow);
    const smokeSessionId = process.env.PIORA_SMOKE_SESSION_ID;
    const preservedSession = smokeSessionId
      ? await mainWindow.webContents.executeJavaScript(createSmokeSessionProbe(smokeSessionId, process.env.PIORA_SMOKE_SESSION_TEXT ?? ""), true)
      : undefined;
    await startup.ready;
    writeFileSync(
      resolve(smokeMarker),
      `${JSON.stringify({
        schema: "piora-portable-smoke-v1",
        ok: true,
        appVersion: app.getVersion(),
        brand: APP_BRAND,
        runtimePaths: {
          userData: app.getPath("userData"),
          sessionData: app.getPath("sessionData"),
          agentDirectory: piAgentDirectoryPath,
          partition: DESKTOP_PARTITION,
        },
        windowTitle: mainWindow.getTitle(),
        ...(preservedSession ? { preservedSession } : {}),
        rendererLoaded: rendererState.rendererLoaded,
        preloadBridgeReady: rendererState.preloadBridgeReady,
        appShellReady: rendererState.appShellReady,
      })}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    logger.info("Portable smoke test reached a healthy bundled service and renderer");
    const smokeHoldPath = VERIFY_SMOKE_SINGLE_INSTANCE ? process.env.PIORA_SMOKE_HOLD_PATH : undefined;
    if (smokeHoldPath) {
      if (dirname(resolve(smokeHoldPath)) !== resolve(app.getPath("userData"))) throw new Error("Smoke hold file must be inside the isolated profile");
      const deadline = Date.now() + 30_000;
      while (!existsSync(smokeHoldPath) && Date.now() < deadline) await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
      if (!existsSync(smokeHoldPath)) throw new Error("Single-instance smoke probe did not release the first process");
    }
    await stopApplication();
    shutdownComplete = true;
    mainWindow.destroy();
    app.exit(0);
    return;
  }

  clipboardController = new ClipboardController({
    directory: join(app.getPath("userData"), "clipboard"), origin: serverUrl, partition: DESKTOP_PARTITION, host: mainWindow,
    trusted: event => isTrustedMainWindowSender(event) || isTrustedCompanionSurfaceSender(event),
    openManager: () => {
      if (!showCompanionPanel("clipboard") || !companionPanelWindow) return null;
      const window = companionPanelWindow;
      const open = () => { if (!window.isDestroyed()) window.webContents.send("pi:menu-action", "clipboard-history"); };
      if (window.webContents.isLoading()) window.webContents.once("did-finish-load", open); else open();
      return window;
    },
    onError: error => logger?.warn("Clipboard operation failed", error),
  });
  // Existing archives may need migration or maintenance. Keep this optional
  // worker off the critical path to the main application window.
  void clipboardController.start().catch(error => logger?.warn("Clipboard startup failed; application remains available", error));
  clipboardController.setShortcut(desktopDevelopmentRuntime ? undefined : toElectronAccelerator(keyboardShortcutBindings["companion.clipboard"]));
  registerFileShellHandlers();
  installDisplayReconciliation();

  if (startup.usesOverlay) {
    recordStartupStage("loading-main-window");
    await loadApplicationWindow(mainWindow, serverUrl, logger);
    startup.markAppLoaded();
    startup.ensureVisible();
    recordStartupStage("waiting-for-startup-handoff");
    await startup.finished;
    if (quitRequested || mainWindow.isDestroyed() || !serverUrl) return;
  } else {
    recordStartupStage("waiting-for-startup-handoff");
    await startup.finished;
    if (quitRequested || mainWindow.isDestroyed() || !serverUrl) return;
    recordStartupStage("loading-main-window");
    await loadApplicationWindow(mainWindow, serverUrl, logger);
    // An aborted first document can suppress ready-to-show even after a later
    // successful navigation. Do not leave the recovered application hidden.
    startup.ensureVisible();
  }
  if (desktopDevelopmentRuntime) startTrayTaskPolling();
  // Clipboard capture and shortcuts are already active; create the renderer
  // only when opened instead of retaining a hidden Chromium page at startup.
  writeLastLaunchedVersion(app.getPath("userData"), app.getVersion(), logger);
  logger.info("Application window is ready", { elapsedMs: Date.now() - startupStartedAt });
  recordStartupStage("ready");
  void observeFirstComposer(mainWindow, serverUrl.origin, () => recordStartupStage("composer-interactive"));
  setImmediate(() => { if (!quitRequested) void initializeDesktopAnalytics(); }).unref();
  try { initializeDshPet(); } catch (error) { logger.warn("DSH Pet initialization failed", error); }
  try { initializeDshMeme(); } catch (error) { logger.warn("DSH Meme initialization failed", error); }
  bindDesktopExtensionsIpc();
}

async function stopApplication(): Promise<void> {
  await clipboardController?.stop().catch(error => { if (error instanceof ClipboardDraftFlushError) throw error; logger?.warn("Clipboard shutdown failed", error); });
  await stopDesktopExtensions().catch(error => logger?.warn("Desktop extension shutdown failed", error));
  if (scheduledUpdateTimer) clearInterval(scheduledUpdateTimer);
  scheduledUpdateTimer = undefined;
  logger?.info("Stopping Piora");
  if (automaticUpdateCheckTimer) clearTimeout(automaticUpdateCheckTimer);
  automaticUpdateCheckTimer = undefined;
  await desktopBrowserManager?.flushStorage().catch((error) => logger?.warn("Unable to persist browser state during shutdown", error));
  desktopBrowserManager?.destroy();
  desktopBrowserManager = undefined;
  await requestHarmonyEmergencyStop("desktop_shutdown");
  if (serverUrl && applicationToken) {
    await fetch(new URL("/api/computer", serverUrl), {
      method: "POST", headers: { [DESKTOP_TOKEN_HEADER]: applicationToken, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }), signal: AbortSignal.timeout(8_000),
    }).catch((error) => logger?.warn("Unable to stop computer control during shutdown", error));
  }
  await server?.stop();
  desktopAnalytics?.stop();
  desktopAnalytics = undefined;
  server = undefined;
  serverUrl = undefined;
  applicationToken = undefined;
  if (trayPollTimer) clearInterval(trayPollTimer);
  trayPollTimer = undefined;
  tray?.destroy();
  tray = null;
  globalShortcut.unregisterAll();
  removeDisplayReconciliation();
  logger?.info("Piora stopped");
}

// Smoke tests run in isolated user-data directories and may execute beside a
// user's installed Piora. They must not lose their startup marker to the
// installed app's single-instance lock.
const hasSingleInstanceLock = (PORTABLE_SMOKE_TEST && !VERIFY_SMOKE_SINGLE_INSTANCE) || app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  const smokeLockMarker = VERIFY_SMOKE_SINGLE_INSTANCE ? process.env.PIORA_SMOKE_LOCK_MARKER : undefined;
  if (smokeLockMarker) {
    if (dirname(resolve(smokeLockMarker)) !== resolve(app.getPath("userData"))) throw new Error("Smoke lock marker must be inside the isolated profile");
    writeFileSync(smokeLockMarker, JSON.stringify({ blocked: true, brandId: APP_BRAND.id }), { encoding: "utf8", flag: "wx" });
  }
  logger.info("Another Piora instance owns the lock; forwarding activation and exiting");
  // A newly downloaded portable version may be opened while an older Piora is
  // still resident in the tray. It cannot take over that live single-instance
  // process, but it can still create the Desktop shortcut when one is missing.
  void app.whenReady().then(async () => {
    const secondaryLogger = new FileLogger(app.getPath("userData"));
    const shortcutResult = installPortableDesktopShortcut(secondaryLogger);
    if (shortcutResult?.status === "created") {
      const chinese = app.getLocale().toLowerCase().startsWith("zh");
      await dialog.showMessageBox({
        type: "info",
        title: brandText("Piora"),
        message: chinese ? brandText("旧版 Piora 仍在后台运行") : brandText("An older Piora is still running"),
        detail: chinese
          ? `已为 ${APP_DISPLAY_NAME} ${app.getVersion()} 创建桌面快捷方式。请从系统托盘退出旧版本，然后重新打开桌面上的 ${APP_DISPLAY_NAME}。`
          : `A Desktop shortcut was created for ${APP_DISPLAY_NAME} ${app.getVersion()}. Quit the older version from the system tray, then open ${APP_DISPLAY_NAME} from the Desktop again.`,
        buttons: [chinese ? "知道了" : "OK"],
        defaultId: 0,
      });
    }
    app.quit();
  }).catch(() => app.exit(1));
} else {
  app.on("second-instance", (_event, argv) => {
    const automatic = argv.includes("--piora-autostart") || argv.includes("--updated");
    focusMainWindow(undefined, automatic ? undefined : "manual_launch");
  });

  app.on("activate", () => {
    if (!mainWindow && serverUrl && logger) {
      mainWindow = createMainWindow(serverUrl, logger);
      attachDesktopBrowserManager(mainWindow, logger);
      return;
    }
    focusMainWindow();
  });

  // Closing the main window keeps the desktop process available from the tray.
  // Only an explicit quit (tray/menu/OS shutdown) tears down the local service.
  app.on("window-all-closed", () => {
    if (quitRequested) app.quit();
  });

  app.on("before-quit", (event) => {
    quitRequested = true;
    if (shutdownComplete) return;
    event.preventDefault();

    shutdownPromise ??= (async () => {
      if (harmonyWindows && !await harmonyWindows.prepareQuit()) { restartRequested = false; quitRequested = false; shutdownPromise = undefined; updateTrayMenu(); return false; }
      harmonyWindows?.destroy();
      await stopApplication(); return true;
    })()
      .then((completed) => {
        if (!completed) return;
        // Schedule a fresh Electron process only after the browser, workers and
        // local server have finished shutting down. A cancelled quit must never
        // leave a relaunch queued for some unrelated later exit.
        if (restartRequested) {
          app.relaunch();
          restartRequested = false;
        }
        shutdownComplete = true;
        app.quit();
      }).catch((error) => {
        logger?.error("Desktop shutdown failed", error);
        if (error instanceof ClipboardDraftFlushError) {
          restartRequested = false; quitRequested = false; shutdownPromise = undefined; updateTrayMenu();
          const chinese = app.getLocale().toLowerCase().startsWith("zh");
          dialog.showErrorBox(chinese ? "编辑草稿尚未保存" : "Edit draft is not saved", chinese ? "请回到剪贴板重试保存草稿，再退出应用。应用仍保持打开。" : error.message);
        } else if (restartRequested) {
          restartRequested = false; quitRequested = false; shutdownPromise = undefined; updateTrayMenu();
          const chinese = app.getLocale().toLowerCase().startsWith("zh");
          dialog.showErrorBox(chinese ? "无法重启 Piora" : "Unable to restart Piora", error instanceof Error ? error.message : String(error));
        } else { shutdownComplete = true; app.quit(); }
      });
  });

  const startupWatchdog = setInterval(() => {
    logger?.warn("Desktop startup is still pending", { stage: startupStage, elapsedMs: Date.now() - desktopStartedAt });
  }, 15_000);
  startupWatchdog.unref();
  void startApplication().catch(async (error: unknown) => {
    clearInterval(startupWatchdog);
    // A requested shutdown can cancel in-flight service/window startup.
    if (quitRequested) return;
    const message = error instanceof Error ? error.message : String(error);
    logger?.error("Desktop startup failed", error);
    const detail = `${message}\n\nStartup stage: ${startupStage}\nVersion: ${app.getVersion()}\n${logger?.fileLoggingAvailable ? `Diagnostic log: ${logger.filePath}` : "Diagnostic log could not be written; copy this error for support."}`;
    try {
      const chinese = app.getLocale().toLowerCase().startsWith("zh");
      const result = await dialog.showMessageBox({
        type: "error", title: brandText("Piora"), message: chinese ? brandText("Piora 启动失败") : brandText("Piora could not start"), detail,
        buttons: logger?.fileLoggingAvailable
          ? (chinese ? ["关闭", "复制错误信息", "打开日志文件夹"] : ["Close", "Copy error details", "Open log folder"])
          : (chinese ? ["关闭", "复制错误信息"] : ["Close", "Copy error details"]),
        defaultId: 1, cancelId: 0, noLink: true,
      });
      if (result.response === 1) await clipboard.writeText(detail);
      if (result.response === 2 && logger?.fileLoggingAvailable) shell.showItemInFolder(logger.filePath);
    } catch (dialogError) {
      logger?.error("Unable to display startup diagnostics", dialogError);
      dialog.showErrorBox(brandText("Piora could not start"), detail);
    }
    await server?.stop().catch((shutdownError) => {
      logger?.error("Unable to stop the web server after a startup failure", shutdownError);
    });
    quitRequested = true;
    shutdownComplete = true;
    app.exit(1);
  }).finally(() => clearInterval(startupWatchdog));
}
