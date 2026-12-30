import type { SessionInfo } from "@/lib/types";
import type { BrowserTabPolicy, TabEntry, TabOverview } from "@/desktop/src/browser/tab-policy";
import type { CollaborationRoom } from "@/lib/room-types";
import type { SettingsKey } from "@/lib/settings-search";
import type { ProjectChoice } from "../new-session-types";

declare global {
  interface Window {
    piDesktop?: {
      vault?: import("@/desktop/src/credential-vault-types").VaultBridge;
      dshPet?: import("@/desktop/src/dsh-pet-types").DshPetBridge;
      desktopExtensions?: import("@/desktop/src/desktop-extension-registry").DesktopExtensionsBridge;
      harmonyMirror?: import("@/desktop/src/harmony-window-types").HarmonyWindowBridge;
      messages?: import("@/desktop/src/harmony-window-types").PioraMessageBridge;
      files?: { getPathForFile: (file: File) => string };
      restartForDataImport?: () => Promise<boolean>;
      finishStartupIntro?: () => void;
      notifyStartupRenderReady?: () => void;
      quickAccess?: import("@/desktop/src/quick-access-types").QuickAccessBridge;
      launcher?: {
        list: (refresh?: boolean) => Promise<{ supported: boolean; warning: string; items: Array<{ id: string; name: string; kind: "app" | "setting"; keywords: string; description: string }> }>;
        open: (id: string) => Promise<void>;
      };
      clipboard?: {
        historyV2?: import("@/desktop/src/clipboard-types").ClipboardBridge;
        readText: () => Promise<string>;
        writeText: (text: string) => Promise<void>;
        readImage: () => Promise<string | null>;
        writeImage: (data: string | Uint8Array) => Promise<void>;
        copyHarmonyMedia?: (media: { kind: "screenshot" | "recording"; path: string }) => Promise<void>;
      };
      selectDirectory: () => Promise<string | null>;
      getRuntimeLog?: () => Promise<import("@/desktop/src/logger").RuntimeLogInfo | null>;
      setRuntimeLog?: (input: import("@/desktop/src/logger").LogSettings) => Promise<{ ok: boolean; info?: import("@/desktop/src/logger").RuntimeLogInfo; error?: string }>;
      selectSpeechPackDirectory?: (defaultPath?: string) => Promise<string | null>;
      getAgentDataDirectory?: () => Promise<{
        currentDirectory: string;
        defaultDirectory: string;
        desktopDirectory?: string;
        configuredBy: "default" | "settings" | "environment";
        environmentOverride: boolean;
        portableRuntimeDirectory?: string;
      } | null>;
      selectAgentDataDirectory?: (defaultPath?: string) => Promise<string | null>;
      applyAgentDataDirectory?: (input: { directory: string; migrate: boolean }) => Promise<{
        ok: boolean;
        code?: "busy" | "environment-override" | "invalid-path" | "same-path" | "overlapping-path" | "installation-path" | "target-not-empty" | "migration-failed" | "persist-failed";
        error?: string;
        sourceDirectory?: string;
        currentDirectory?: string;
      }>;
      platform?: string;
      notifyCompletion?: (taskTitle?: string, sessionId?: string) => Promise<boolean>;
      notifyAutomation?: (taskTitle: string, status: "succeeded" | "failed" | "interrupted", sessionId?: string) => Promise<boolean>;
      notifyUserInput?: (taskTitle?: string, sessionId?: string) => Promise<boolean>;
      onNotificationSession?: (listener: (sessionId: string) => void) => () => void;
      openMenu?: (menu: "file" | "edit" | "view" | "help", x: number, y: number) => Promise<boolean>;
      setMenuLocale?: (locale: "en" | "zh-CN") => Promise<boolean>;
      getUpdateState?: () => Promise<DesktopUpdateState | null>;
      getUpdateSchedule?: () => Promise<{ enabled: boolean; time: string; supported: boolean; unsupportedReason?: DesktopUpdateState["unsupportedReason"] } | null>;
      setUpdateSchedule?: (input: { enabled: boolean; time: string }) => Promise<{ enabled: boolean; time: string; supported: boolean; unsupportedReason?: DesktopUpdateState["unsupportedReason"] } | null>;
      setUpdateBlocker?: (key: string, blocked: boolean) => Promise<void>;
      checkForUpdates?: () => Promise<DesktopUpdateState | null>;
      downloadUpdate?: () => Promise<DesktopUpdateState | null>;
      installUpdate?: () => Promise<boolean>;
      onUpdateState?: (listener: (state: DesktopUpdateState) => void) => () => void;
      revealPath?: (filePath: string) => Promise<boolean>;
      openPath?: (filePath: string) => Promise<boolean>;
      setCompanionWindowVisible?: (visible: boolean) => Promise<boolean>;
      setCompanionWindowAlwaysOnTop?: (alwaysOnTop: boolean) => Promise<boolean>;
      setCompanionWindowExpanded?: (expanded: boolean) => Promise<boolean>;
      moveCompanionWindow?: (input: {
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
      }) => Promise<{ ok: boolean; direction?: "left" | "right"; durationMs?: number }>;
      onCompanionMotion?: (listener: (state: {
        moving: boolean;
        direction: "left" | "right" | null;
        dragEnded?: boolean;
      }) => void) => () => void;
      setCompanionMovementArea?: (area: "screen" | "bottom-right") => Promise<boolean>;
      resizeCompanion?: (kind: "start" | "move" | "end", corner?: string) => Promise<boolean>;
      setCompanionHitTest?: (region: { x: number; y: number; width: number; height: number } | null) => Promise<boolean>;
      companionAction?: (action: "focus-main" | "open-settings" | "open-panel" | "hide" | "open-session", sessionId?: string) => Promise<boolean>;
      getAutoLaunchState?: () => Promise<{
        supported: boolean;
        enabled: boolean;
        error?: "read-failed" | "update-failed" | "approval-required";
      }>;
      setAutoLaunchEnabled?: (enabled: boolean) => Promise<{
        supported: boolean;
        enabled: boolean;
        error?: "read-failed" | "update-failed" | "approval-required";
      }>;
      setGlobalShortcut?: (enabled: boolean) => Promise<boolean>;
      setKeyboardShortcuts?: (bindings: Record<string, string | null>) => Promise<boolean>;
      setNetworkProxy?: (settings: {
        mode: "system" | "manual" | "direct";
        proxyUrl: string;
        bypass: string;
      }) => Promise<boolean>;
      selectHarmonyRuntimePath?: (kind: "sdk" | "hdc") => Promise<string | null>;
      onMenuAction?: (listener: (action: string) => void) => () => void;
      browser?: {
        tools?: import("@/desktop/src/browser/contracts").BrowserToolInvoke;
        onToolsEvent?: (listener: (event: import("@/desktop/src/browser/contracts").BrowserToolsEvent) => void) => () => void;
        getPreferences?: () => Promise<import("@/desktop/src/browser-preferences").BrowserDownloadPreferences>;
        getTabPolicy?: () => Promise<BrowserTabPolicy>;
        setTabPolicy?: (tabs: BrowserTabPolicy) => Promise<BrowserTabPolicy>;
        setPreferences?: (input: { directory: string; askEachTime: boolean }) => Promise<import("@/desktop/src/browser-preferences").BrowserDownloadPreferences>;
        getState: () => Promise<DesktopBrowserState | null>;
        action: (input: DesktopBrowserAction) => Promise<DesktopBrowserState | null>;
        setViewport: (bounds: { x: number; y: number; width: number; height: number }, visible: boolean) => Promise<boolean>;
        importChromeBookmarks: () => Promise<ChromeBookmarkImportResult | null>;
        showBookmarkMenu: (nodes: ImportedChromeBookmarkNode[], position: { x: number; y: number }) => Promise<string | null>;
        onState: (listener: (state: DesktopBrowserState) => void) => () => void;
        onDownload: (listener: (download: DesktopBrowserDownload) => void) => () => void;
        getAgentBackend?: () => Promise<DesktopBrowserAgentBackend>;
        onAgentBackend?: (listener: (backend: DesktopBrowserAgentBackend) => void) => () => void;
        onAgentActivity?: (listener: (activity: DesktopBrowserAgentActivity) => void) => () => void;
      };
    };
  }
}

export interface DesktopUpdateState {
  status: "unsupported" | "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "error";
  unsupportedReason?: "non-stable" | "installer-required";
  currentVersion: string;
  audience: "stable" | "preview";
  source?: "github" | "internal";
  latestVersion?: string;
  availableVersion?: string;
  releaseNotes?: string;
  progressPercent?: number;
  bytesPerSecond?: number;
  transferredBytes?: number;
  totalBytes?: number;
  error?: string;
}

export interface DesktopBrowserState {
  navigationEpoch?: number;
  zoomFactor?: number;
  tabCount?: number;
  tabOverview?: TabOverview;
  idleTabCount?: number;
  vaultProtected?: boolean;
  vaultMatches?: number;
  loginNotice?: string;
  profile?: DesktopBrowserProfile;
  sessionId: string;
  activeTabId: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  tabs: TabEntry[];
  title: string;
  url: string;
  agentTabId?: string | null;
  agentOperating?: boolean;
  agentRecovering?: boolean;
  agentWaiting?: boolean;
  agentWaitReason?: string;
  agentWaitPurpose?: "login" | "confirmation";
}

export interface DesktopBrowserAgentActivity {
  sessionId: string;
  tabId: string | null;
  operating: boolean;
  recovering?: boolean;
  waiting?: boolean;
  reason?: string;
  purpose?: "login" | "confirmation";
}

export type DesktopBrowserAgentBackend = "desktop" | "playwright";

export interface DesktopBrowserProfile {
  isolated: boolean;
  label: string;
}

export interface DesktopBrowserAction {
  action: "back" | "close_tab" | "close_idle_tabs" | "sleep_tabs" | "pin_tab" | "reopen_tab" | "clear_recent" | "forward" | "navigate" | "new_tab" | "reload" | "set_session" | "set_profile" | "switch_tab" | "configure_login" | "show_agent_tab" | "zoom_in" | "zoom_out" | "zoom_reset";
  pinned?: boolean;
  followAgent?: boolean;
  profile?: DesktopBrowserProfile;
  sessionId?: string;
  tabId?: string;
  url?: string;
}

export interface ImportedChromeBookmark {
  id: string;
  type: "bookmark";
  title: string;
  url: string;
}

export interface ImportedChromeBookmarkFolder {
  children: ImportedChromeBookmarkNode[];
  id: string;
  title: string;
  type: "folder";
}

export type ImportedChromeBookmarkNode = ImportedChromeBookmark | ImportedChromeBookmarkFolder;

export interface ImportedChromeBookmarkProfile {
  children: ImportedChromeBookmarkNode[];
  id: string;
  title: string;
}

export interface ChromeBookmarkImportResult {
  bookmarkCount: number;
  profiles: ImportedChromeBookmarkProfile[];
}

export interface DesktopBrowserDownload {
  filename: string;
  path: string;
  percent: number;
  state: "cancelled" | "completed" | "interrupted" | "progressing";
}

export interface SessionSidebarProps {
  selectedSession?: SessionInfo | null;
  selectedSubagent?: import("@/lib/subagent-types").SubagentSelection;
  onOpenSubagent?: (session: SessionInfo, agentId: string, openerId: string) => void;
  selectedSessionId: string | null;
  selectedRoomId?: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onSelectActivitySession?: (session: SessionInfo, sideId?: string) => Promise<boolean>;
  activityShortcut?: string;
  sidebarVisible?: boolean;
  onSelectSearchResult?: (session: SessionInfo, entryId: string) => void;
  onOpenSearchFile?: (path: string, name: string, options?: { line?: number; column?: number }) => void;
  onSelectRoom?: (room: CollaborationRoom, isRestore?: boolean) => void;
  initialRoomId?: string | null;
  onInitialRoomRestoreDone?: () => void;
  onNewSession?: (sessionId: string, cwd: string) => void;
  onRequestNewSession?: (project?: ProjectChoice) => void;
  initialSessionId?: string | null;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (session: SessionInfo, sessionIds?: string[]) => void;
  selectedCwd?: string | null;
  onCwdChange?: (cwd: string | null, projectRoot?: string | null) => void;
  onOpenSettings?: (key?: SettingsKey, itemId?: string) => void;
  activeProjectRoot?: string | null;
}

export interface SessionSidebarHandle {
  openProjectPicker: () => void;
  openConversationSearch: () => void;
  focusPrimaryNavigation: () => void;
  toggleActivityView: (forceOpen?: boolean) => void;
  findSession: (id: string) => SessionInfo | undefined;
}
