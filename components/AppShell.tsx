"use client";
import { SettingsProjectEmpty } from "./settings/SettingsProjectEmpty";
import { brandText, APP_DISPLAY_NAME } from "@/lib/branding";
import { requestGitStatus } from "@/lib/git-status-client";
import type { AutomationNotification } from "@/lib/automation-types";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useGlobalKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { ContinueSubagentContext, OpenSubagentContext } from "@/hooks/useSubagents";
import { SubagentInspector } from "./SubagentInspector";
import { buildContinueSubagentPrompt } from "./subagents/format";
import type { SubagentDetail, SubagentSelection } from "@/lib/subagent-types";
import { useApplicationShortcuts } from "@/hooks/useApplicationShortcuts";
import { SessionSidebar, type SessionSidebarHandle } from "./SessionSidebar";
import { useActivityNavigation } from "./sidebar/activity-view/useActivityNavigation";
import { notifySessionActivity } from "./sidebar/sidebar-utils";
import { ChatWindow, type TaskControls } from "./ChatWindow";
import { NewSessionProjectPicker } from "./NewSessionProjectPicker";
import type { NewSessionInitialPrompt, NewSessionLaunch, ProjectChoice } from "./new-session-types";
import type { Tab } from "./TabBar";
import type { RightPanelHandle } from "./workspace/RightPanel";
import type { FilePaneLayout } from "./workspace/FilePaneControls";
import { rightPanelLayoutScope, useRightPanelLayout } from "@/hooks/useRightPanelLayout";
import { RunChangesSummary } from "./workspace/RunChangesSummary";
import { useRunFileChanges } from "./workspace/useRunFileChanges";
import { ComputerActivityStrip } from "./computer/ComputerActivityStrip";
import { AnswerLinkProvider } from "./AnswerLinkProvider";
import { HtmlPreviewProvider } from "./file-viewer/HtmlPreviewProvider";
import { shouldDefaultChatFileToPreview } from "@/lib/file-preview/html-preview";
import { useAnswerLinkNavigation } from "@/hooks/useAnswerLinkNavigation";
import { useBrowserPanelNavigation } from "@/hooks/useBrowserPanelNavigation";
import { isWorkflowSidePanelTab, OPEN_WORKFLOW_PANEL_EVENT, type OpenWorkflowPanelDetail } from "./workflow/workflow-events";
import { useRoomSelection } from "@/hooks/useRoomSelection";
import type { RoomWorkspaceHandle } from "./RoomWorkspace";
import type { SettingsKey } from "@/lib/settings-search";
import type { ModelSettingsFocusTarget } from "@/lib/model-image-error";
import { useTheme } from "@/hooks/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import {
  NOTIFICATION_SESSION_EVENT,
  sanitizeNotificationSessionId,
  useCompletionNotification,
} from "@/hooks/useCompletionNotification";
import { useRunningTaskSnapshots } from "@/hooks/useTaskStatus";
import { useProjectNotificationPreferences } from "@/hooks/useProjectNotificationPreferences";
import { isProjectNotificationMuted } from "@/lib/project-notification-preferences";
import { useCompanionPets } from "@/hooks/useCompanionPets";
import { useCompanionPreferences } from "@/hooks/useCompanionPreferences";
import { useCompanionWorkRhythm } from "@/hooks/useCompanionWorkRhythm";
import { useAgentThemeMoodPublisher } from "@/hooks/useAgentThemeMood";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { copyText } from "@/lib/clipboard";
import { getFileName } from "@/lib/file-paths";
import { resolveFileReferenceTarget, type OpenFileReference } from "@/lib/file-references";
import { showPioraMessage } from "./PioraMessage";
import { openChatFile } from "./file-viewer/open-chat-file";
import { buildAtMentionText, buildFileAtMentionsText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import { getInitialNavigation } from "@/lib/initial-navigation";
import { historyLocationUrl, readHistoryLocation, type HistoryChatControls, type HistoryLocation } from "@/lib/history-navigation";
import {
  getDefaultRightPanelWidth,
  getRightPanelMaxWidth,
  getSidebarMaxWidth,
  observePanelMode,
  RIGHT_PANEL_FALLBACK_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  CHAT_MIN_WIDTH_WITH_RIGHT_PANEL,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  WORKSPACE_MIN_WIDTH,
} from "@/lib/panel-layout";
import type { SessionInfo } from "@/lib/types";
import type { CollaborationRoom } from "@/lib/room-types";
import type { DesktopUpdateState } from "./sidebar/sidebar-types";
import type { GitStatusResponse } from "@/lib/git-types";
import { GitToolsPopover } from "./workspace/GitToolsPopover";
import { useSideChatSettings } from "@/hooks/useSideChatSettings";
import { useSideChatController } from "./side-chat/useSideChatController";
import { SideChatSwitcherPopover } from "./side-chat/SideChatSwitcherPopover";
import { SideChatCloseConfirmDialog } from "./side-chat/SideChatCloseConfirmDialog";
import { dispatchFocusSideChatComposer, isSideChatTab } from "./side-chat/side-chat-events";
import sideChatStyles from "./side-chat/SideChat.module.css";
import { extractEarlySessionTitleQuery } from "@/lib/session-title-prompt";
import { readSessionTitleModel, readSessionTitlePrompt } from "@/lib/session-title-settings";
import { useProfileChanges } from "./identities/profileChanges";
import { DirectTitle } from "./identities/ConversationIdentity";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { clearModelCatalogCache } from "@/lib/model-catalog-client";
import { fetchSessionMetadata } from "@/lib/session-catalog-client";
import type { SessionCapabilitiesState } from "@/lib/session-capabilities";

function getSelectionHistoryState(): Record<string, unknown> {
  const currentState = window.history.state;
  const nextState = currentState && typeof currentState === "object"
    ? { ...currentState }
    : {};
  // Incoming Next markers bypass its native-history synchronization. Let Next
  // attach its current router tree and markers while retaining custom data.
  delete nextState.__NA;
  delete nextState._N;
  return nextState;
}

function replaceUrlWithoutNextNavigation(url: string): void {
  // Native history updates synchronize Next's canonical URL without fetching a
  // route. Later router commits must see the same URL as Piora's selection.
  window.history.replaceState(getSelectionHistoryState(), "", url);
}

function pushUrlWithoutNextNavigation(url: string): void {
  window.history.pushState(getSelectionHistoryState(), "", url);
}
import type { ChatInputHandle } from "./ChatInput";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { canSendCompanionPhrase, type CompanionActivity } from "@/lib/companion";
import { buildCompanionInteractionContext, requestCompanionSpeech } from "@/lib/companion-interaction";
import { AliIcon } from "./AliIcon";
import { ConfirmationHost, requestConfirmation } from "./ConfirmDialog";
import { useCommands } from "@/hooks/useCommands";
import {
  APPLICATION_SHORTCUTS,
  KEYBOARD_SHORTCUT_STORAGE_KEY,
  serializeShortcutOverrides,
  formatShortcutBinding,
  isMacPlatform,
  shortcutMatchesEvent,
  shouldPreserveApplicationShortcut,
} from "@/lib/keyboard-shortcuts";
import { filterGuiCommands, type Command, type CommandContext, type PiSlashCommand } from "@/lib/commands";
import { SETTINGS_REOPEN_STORAGE_KEY } from "@/lib/settings-portability";
import {
  findReopenableFileTab,
  moveFileTab,
  openFileTab,
  rememberClosedFileTabs,
  tabsAfter,
  tabsExcept,
  updateInlineHtmlTab,
  type FileTabOpenOptions,
  type InlineHtmlPreviewPayload,
} from "@/lib/file-tabs";
import {
  parseWorkspaceContinuity,
  updateWorkspaceContinuity,
  workspaceContinuityStorageKey,
} from "@/lib/workspace-continuity";

type SessionCopyField = "file" | "id";
type TopPanel = "project" | "system" | "session" | "language" | "taskControls";
type DesktopMenuId = "file" | "edit" | "view" | "help";

const TOP_BAR_ICON_BUTTON_SIZE = 36;
const LANGUAGE_MENU_WIDTH = 176;
const PROJECT_MENU_WIDTH = 360;
const TASK_CONTROLS_MENU_WIDTH = 336;
const SYSTEM_PROMPT_MENU_WIDTH = 480;
const SUBAGENT_PANEL_DEFAULT_WIDTH = 520;

// Settings and secondary dialogs are not part of the first usable frame.
// Keeping them out of the startup chunk avoids parsing their large management
// surfaces while the desktop splash is still visible.
function SettingsSectionLoading() {
  const { t } = useI18n();
  return <div role="status" style={{ padding: 32, color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>{t("i18n.loading")}</div>;
}

const SettingsDialog = dynamic(() => import("./SettingsDialog").then((module) => module.SettingsDialog), { ssr: false, loading: SettingsSectionLoading });
const RoomWorkspace = dynamic(() => import("./RoomWorkspace").then((module) => module.RoomWorkspace), { ssr: false });
const RightPanel = dynamic(() => import("./workspace/RightPanel").then((module) => module.RightPanel), { ssr: false, loading: SettingsSectionLoading });
const SystemPromptEditor = dynamic(() => import("./SystemPromptEditor").then((module) => module.SystemPromptEditor), { ssr: false });
const CompanionPet = dynamic(() => import("./CompanionPet").then((module) => module.CompanionPet), { ssr: false });
const ModelsConfig = dynamic(() => import("./ModelsExperience").then((module) => module.ModelsExperience), { ssr: false });
const SmartShellSettings = dynamic(() => import("./SmartShellSettings").then((module) => module.SmartShellSettings), { ssr: false, loading: SettingsSectionLoading });
const SkillsConfig = dynamic(() => import("./SkillsConfig").then((module) => module.SkillsConfig), { ssr: false, loading: SettingsSectionLoading });
const PluginsConfig = dynamic(() => import("./PluginsConfig").then((module) => module.PluginsConfig), { ssr: false, loading: SettingsSectionLoading });
const DesktopExtensionsSettings = dynamic(() => import("./DesktopExtensionsSettings").then((module) => module.DesktopExtensionsSettings), { ssr: false, loading: SettingsSectionLoading });
const ExtensionsConfig = dynamic(() => import("./ExtensionsConfig").then((module) => module.ExtensionsConfig), { ssr: false, loading: SettingsSectionLoading });
const ProjectToolsConfig = dynamic(() => import("./ProjectToolsConfig").then((module) => module.ProjectToolsConfig), { ssr: false, loading: SettingsSectionLoading });
const AppearanceSettings = dynamic(() => import("./AppearanceSettings").then((module) => module.AppearanceSettings), { ssr: false });
const CompanionSettingsDialog = dynamic(() => import("./CompanionSettingsDialog").then((module) => module.CompanionSettingsDialog), { ssr: false });
const SpeechSettings = dynamic(() => import("./SpeechSettings").then((module) => module.SpeechSettings), { ssr: false });
const UsageStatsPanel = dynamic(() => import("./UsageStatsPanel").then((module) => module.UsageStatsPanel), { ssr: false });
const ChatStorageSettingsPage = dynamic(() => import("./settings/ChatStorageSettingsPage").then((module) => module.ChatStorageSettingsPage), { ssr: false });
const AutomationPanel = dynamic(() => import("./AutomationPanel").then((module) => module.AutomationPanel), { ssr: false });
const SessionHistoryWorkbench = dynamic(() => import("./SessionHistoryWorkbench").then((module) => module.SessionHistoryWorkbench), { ssr: false });
const CommandPalette = dynamic(() => import("./CommandPalette").then((module) => module.CommandPalette), { ssr: false });
const DesktopUpdateDialog = dynamic(() => import("./DesktopUpdateDialog").then((module) => module.DesktopUpdateDialog), { ssr: false });
const ShortcutSettings = dynamic(() => import("./ShortcutSettings").then((module) => module.ShortcutSettings), { ssr: false });
const FirstRunOnboarding = dynamic(() => import("./FirstRunOnboarding").then((module) => module.FirstRunOnboarding), { ssr: false });

export function AppShell() {
  const searchParams = useSearchParams();
  const [initialNavigation] = useState(() => getInitialNavigation(searchParams ?? new URLSearchParams()));
  const [initialRoomId] = useState(() => searchParams?.get("room") ?? null);
  const [appHydrated, setAppHydrated] = useState(false);
  useEffect(() => setAppHydrated(true), []);
  useTheme();
  const { locale, setLocale, t: translate, supportedLocales } = useI18n();
  const { bindings: shortcutBindings } = useApplicationShortcuts();
  const acceptedShortcutBindingsRef = useRef<typeof shortcutBindings | null>(null);
  const shortcutApplyQueueRef = useRef<Promise<void>>(Promise.resolve());
  const shortcutApplyRevisionRef = useRef(0);
  const {
    notificationEnabled,
    notificationCapability,
    onNotificationToggle,
    notifyCompletion,
    notifyAutomation,
    notifyUserInput,
  } = useCompletionNotification();
  const { mutedProjectRoots } = useProjectNotificationPreferences();
  const runningTaskSnapshots = useRunningTaskSnapshots();
  const companionWorkRhythm = useCompanionWorkRhythm(runningTaskSnapshots);
  useEffect(() => {
    if (!notificationEnabled) return;
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch("/api/automations/notifications", { cache: "no-store" });
        if (!response.ok || stopped) return;
        const payload = await response.json() as { notifications?: AutomationNotification[] };
        const notifications = Array.isArray(payload.notifications) ? payload.notifications : [];
        const delivered: string[] = [];
        const sessionIds = notifications.flatMap(notification => notification.sessionId ? [notification.sessionId] : []);
        const sessions = await fetchSessionMetadata(sessionIds).catch(() => []);
        const sessionsById = new Map(sessions.map(session => [session.id, session]));
        for (const notification of notifications) {
          const session = notification.sessionId ? sessionsById.get(notification.sessionId) : undefined;
          if (session && isProjectNotificationMuted(mutedProjectRoots, session.projectRoot ?? session.cwd)) {
            delivered.push(notification.id);
            continue;
          }
          const reason = notification.pauseReason === "missing-session" ? translate("automations.missingSession")
            : (notification.failureCount ?? 0) > 1 ? translate("automations.failures", { count: notification.failureCount! }) : "";
          if (await notifyAutomation(reason ? reason + " · " + notification.title : notification.title,
            notification.status, notification.pauseReason ? undefined : notification.sessionId)) delivered.push(notification.id);
        }
        if (delivered.length > 0 && !stopped) {
          await fetch("/api/automations/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: delivered }) });
        }
      } catch { /* the scheduler may still be starting */ }
    };
    void poll();
    const timer = setInterval(() => void poll(), 10_000);
    return () => { stopped = true; clearInterval(timer); };
  }, [mutedProjectRoots, notificationEnabled, notifyAutomation, translate]);
  const isMobile = useIsMobile();
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const selectedSessionIdRef = useRef<string | null>(null);
  selectedSessionIdRef.current = selectedSession?.id ?? null;
  const [focusedEntryId, setFocusedEntryId] = useState<string | null>(() => initialNavigation.entryId);

  // A pending extension dialog (question card, select, confirm, editor) stalls
  // its session until the user answers. When a session newly enters that
  // state, raise a system notification so the user notices even while another
  // tab, window, or session has focus. Sessions the user is actively looking
  // at stay silent because the dialog is already on screen.
  const pendingInputSessionsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const pendingIds = new Set(
      runningTaskSnapshots.filter((snapshot) => snapshot.pendingApproval).map((snapshot) => snapshot.id),
    );
    const previous = pendingInputSessionsRef.current;
    const newlyPending = runningTaskSnapshots.filter((snapshot) => snapshot.pendingApproval && !previous.has(snapshot.id));
    pendingInputSessionsRef.current = pendingIds;
    if (newlyPending.length === 0) return;
    const appInForeground = document.visibilityState === "visible" && document.hasFocus();
    void (async () => {
      const sessionIds = newlyPending.map(snapshot => snapshot.id).filter(id => id !== selectedSession?.id);
      const sessions = await fetchSessionMetadata(sessionIds).catch(() => []);
      const sessionsById = new Map(sessions.map(session => [session.id, session]));
      for (const snapshot of newlyPending) {
        if (snapshot.id === selectedSession?.id && appInForeground) continue;
        const session = snapshot.id === selectedSession?.id ? selectedSession : sessionsById.get(snapshot.id);
        if (session && isProjectNotificationMuted(mutedProjectRoots, session.projectRoot ?? session.cwd)) continue;
        void notifyUserInput(snapshot.title ?? undefined, snapshot.id);
      }
    })();
  }, [mutedProjectRoots, runningTaskSnapshots, selectedSession, notifyUserInput]);

  const lastClaimedInitialPromptRef = useRef<string | null>(null);
  const automaticTitleRequestsRef = useRef<Set<string>>(new Set());
  const titleRunningSessionsRef = useRef<Set<string>>(new Set());
  const { selectedRoom, setSelectedRoom, updateSelectedRoom, clearDeletedRoom } = useRoomSelection();
  const roomWorkspaceRef = useRef<RoomWorkspaceHandle>(null);
  const [roomBrowser, setRoomBrowser] = useState<{ roomId: string; sessionId: string; manual: boolean } | null>(null);
  const roomPanelMember = selectedRoom?.members.find((member) => roomBrowser?.roomId === selectedRoom.id && member.binding.sessionId === roomBrowser.sessionId)
    ?? selectedRoom?.members.find((member) => member.memberId === selectedRoom.coordination.coordinatorMemberId)
    ?? selectedRoom?.members[0];
  // When user clicks +, we only store the cwd — no fake session id
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [newSessionInitialModel, setNewSessionInitialModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [newSessionInitialPrompt, setNewSessionInitialPrompt] = useState<NewSessionInitialPrompt | null>(null);
  const [launcherRequest, setLauncherRequest] = useState<{ key: number; project: ProjectChoice } | null>(null);
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  useProfileChanges(setSelectedSession, setRefreshKey);
  const [sessionKey, setSessionKey] = useState(0);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [onboardingRestartKey, setOnboardingRestartKey] = useState(0);
  const [onboardingProjectPickerRequestKey, setOnboardingProjectPickerRequestKey] = useState(0);
  // Undefined follows the sidebar until the launcher explicitly selects or clears a project.
  const [onboardingProjectCwd, setOnboardingProjectCwd] = useState<string | null | undefined>(undefined);
  const [onboardingPromptSubmittedKey, setOnboardingPromptSubmittedKey] = useState(0);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [mcpToolsFocus, setMcpToolsFocus] = useState<{ name: string; toolNames: string[] } | null>(null);
  const [modelsFocus, setModelsFocus] = useState<ModelSettingsFocusTarget | null>(null);
  const [settingsKey, setSettingsKey] = useState<SettingsKey>("general");
  const [settingsItemId, setSettingsItemId] = useState<string>();
  const [historyDialogOpen, setHistoryDialogOpen] = useState(() => readHistoryLocation(searchParams ?? new URLSearchParams()).open);
  const [historyLocation, setHistoryLocation] = useState<HistoryLocation>(() => readHistoryLocation(searchParams ?? new URLSearchParams()));
  const [historyControls, setHistoryControls] = useState<HistoryChatControls | null>(null);
  const historyReturnFocus = useRef<HTMLElement | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const rightPanelLayout = rightPanelLayoutScope(selectedSession?.id, selectedRoom?.id);
  const rightPanelSessionId = selectedRoom ? roomPanelMember?.binding.sessionId ?? null : selectedSession?.id ?? null;
  const rightPanelScope = selectedRoom ? `room:${selectedRoom.id}:${rightPanelSessionId ?? ""}` : `chat:${rightPanelSessionId ?? `new:${sessionKey}`}`;
  const {
    rightPanelOpen, rightPanelTab, rightPanelMaximized, openRightPanelTools, restoredSideChatTab,
    setRightPanelOpen, setRightPanelTab, setRightPanelMaximized, setOpenRightPanelTools, promoteDraftRightPanel, clearLegacySideChatTab,
    closeWorkflowTab,
  } = useRightPanelLayout(
    rightPanelLayout,
    rightPanelLayoutScope(initialNavigation.sessionId, initialRoomId),
    rightPanelSessionId,
    rightPanelScope,
  );
  const [subagentSelection, setSubagentSelection] = useState<SubagentSelection>();
  const subagentFocus = useRef<{ openerId: string; restore: boolean } | null>(null);
  const shownSubagent = !selectedRoom && !settingsDialogOpen && !historyDialogOpen && subagentSelection?.parentSessionId === selectedSession?.id ? subagentSelection : undefined;
  const subagentPanelOpen = Boolean(shownSubagent);
  const effectiveRightPanelOpen = (rightPanelOpen || subagentPanelOpen) && !settingsDialogOpen;
  const [subagentInspectorWide, setSubagentInspectorWide] = useState(false);
  const [rightPanelHasOpened, setRightPanelHasOpened] = useState(false);
  useBrowserPanelNavigation(rightPanelScope, rightPanelTab, setRightPanelOpen, rightPanelLayout);
  const [fileNavMode, setFileNavMode] = useState<"tree" | "run">("tree");
  const [filePaneLayout, setFilePaneLayout] = useState<FilePaneLayout>("split");
  const showAnswerBrowser = useCallback(() => { setRightPanelTab("browser"); setRightPanelOpen(true); }, [setRightPanelTab, setRightPanelOpen]);
  const answerNavigation = useAnswerLinkNavigation(
    selectedRoom ? `room:${selectedRoom.id}:${roomPanelMember?.binding.sessionId ?? ""}` : `chat:${selectedSession?.id ?? "new"}`,
    showAnswerBrowser,
  );
  const [selectedAutomationId, setSelectedAutomationId] = useState<string | null>(null);
  const [rightPanelOverlayMode, setRightPanelOverlayMode] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [piSlashCommands, setPiSlashCommands] = useState<PiSlashCommand[]>([]);
  const [currentIsGitRepository, setCurrentIsGitRepository] = useState(false);
  const [mobileSidebarReady, setMobileSidebarReady] = useState(false);
  const [desktopChrome, setDesktopChrome] = useState(false);
  const [globalShortcutEnabled, setGlobalShortcutEnabled] = useState(false);
  const [openDesktopMenuId, setOpenDesktopMenuId] = useState<DesktopMenuId | null>(null);
  const [desktopUpdateState, setDesktopUpdateState] = useState<DesktopUpdateState | null>(null);
  const [desktopUpdateDialogOpen, setDesktopUpdateDialogOpen] = useState(false);
  const desktopUpdateInstallPendingRef = useRef(false);
  const sidebarWidthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const rightPanelWidthRef = useRef(RIGHT_PANEL_FALLBACK_WIDTH);
  const subagentPanelWidthRef = useRef(SUBAGENT_PANEL_DEFAULT_WIDTH);
  const getResponsiveRightPanelWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_FALLBACK_WIDTH
      : getDefaultRightPanelWidth(window.innerWidth),
    [],
  );
  const getResponsiveSidebarMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? SIDEBAR_MAX_WIDTH
      : getSidebarMaxWidth({
        viewportWidth: window.innerWidth,
        rightPanelOpen: effectiveRightPanelOpen,
        rightPanelWidth: subagentPanelOpen ? subagentPanelWidthRef.current : rightPanelWidthRef.current,
      }),
    [effectiveRightPanelOpen, subagentPanelOpen],
  );
  const getResponsiveRightPanelMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_MAX_WIDTH
      : getRightPanelMaxWidth({
        viewportWidth: window.innerWidth,
        sidebarOpen,
        sidebarWidth: sidebarWidthRef.current,
      }),
    [sidebarOpen],
  );
  const sidebarResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeSidebar"),
    cssVariable: "--sidebar-width",
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    getMaxWidth: getResponsiveSidebarMaxWidth,
    growthDirection: "right",
    maxWidth: SIDEBAR_MAX_WIDTH,
    minWidth: SIDEBAR_MIN_WIDTH,
    storageKey: "pi-sidebar-width",
    widthRef: sidebarWidthRef,
  });
  const rightPanelResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeFilePanel"),
    cssVariable: "--right-panel-width",
    defaultWidth: RIGHT_PANEL_FALLBACK_WIDTH,
    getDefaultWidth: getResponsiveRightPanelWidth,
    getMaxWidth: getResponsiveRightPanelMaxWidth,
    growthDirection: "left",
    maxWidth: RIGHT_PANEL_MAX_WIDTH,
    minWidth: RIGHT_PANEL_MIN_WIDTH,
    storageKey: "pi-right-panel-width",
    widthRef: rightPanelWidthRef,
  });
  const subagentPanelResizer = useResizablePanel({
    ariaLabel: translate("subagent.resizeDetails"),
    cssVariable: "--subagent-panel-width",
    defaultWidth: SUBAGENT_PANEL_DEFAULT_WIDTH,
    getMaxWidth: getResponsiveRightPanelMaxWidth,
    growthDirection: "left",
    maxWidth: RIGHT_PANEL_MAX_WIDTH,
    minWidth: RIGHT_PANEL_MIN_WIDTH,
    panelRef: rightPanelResizer.panelRef,
    storageKey: "pi-subagent-panel-width",
    widthRef: subagentPanelWidthRef,
  });
  const reclampSidebarWidth = sidebarResizer.reclampWidth;
  const reclampRightPanelWidth = subagentPanelOpen ? subagentPanelResizer.reclampWidth : rightPanelResizer.reclampWidth;
  // On mobile the sidebar is an overlay drawer; hide it by default so the chat
  // is visible on load. Runs once the breakpoint resolves after hydration.
  useEffect(() => {
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);
  useEffect(() => {
    setMobileSidebarReady(true);
  }, []);
  useEffect(() => {
    try {
      if (!["general", "data"].includes(window.sessionStorage.getItem(SETTINGS_REOPEN_STORAGE_KEY) ?? "")) return;
      window.sessionStorage.removeItem(SETTINGS_REOPEN_STORAGE_KEY);
      setSettingsKey("data");
      setSettingsDialogOpen(true);
    } catch {
      // Import still applies when session storage is unavailable; only reopening is skipped.
    }
  }, []);
  useEffect(() => observePanelMode(window, setRightPanelOverlayMode), []);
  useEffect(() => {
    if (rightPanelOverlayMode && rightPanelOpen && sidebarOpen) setSidebarOpen(false);
  }, [rightPanelOpen, rightPanelOverlayMode, sidebarOpen]);
  useEffect(() => {
    if (!effectiveRightPanelOpen) return;
    reclampSidebarWidth();
    reclampRightPanelWidth();
  }, [effectiveRightPanelOpen, reclampRightPanelWidth, reclampSidebarWidth]);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const sessionSidebarRef = useRef<SessionSidebarHandle>(null);
  const rightPanelRef = useRef<RightPanelHandle>(null);

  useEffect(() => {
    if (rightPanelOpen) setRightPanelHasOpened(true);
  }, [rightPanelOpen]);

  const {
    preferences: companionPreferences,
    setPreferences: setCompanionPreferences,
    setOpen: setCompanionOpen,
  } = useCompanionPreferences();
  const companionOpen = companionPreferences.open;
  const companionAlwaysOnTop = companionPreferences.alwaysOnTop;
  const companionPets = useCompanionPets(companionOpen || (settingsDialogOpen && settingsKey === "companion"));
  const activeCompanionPet = companionPets.catalog?.installed.find(
    (pet) => pet.id === companionPreferences.selectedPetId,
  ) ?? null;
  const [companionActivity, setCompanionActivity] = useState<CompanionActivity>(() => ({
    status: "idle",
    cause: "",
  }));
  useAgentThemeMoodPublisher({
    currentActivity: companionActivity,
    runningTasks: runningTaskSnapshots,
    activeSessionId: selectedSession?.id ?? null,
  });
  const topBarRef = useRef<HTMLDivElement>(null);
  const projectBtnRef = useRef<HTMLButtonElement>(null);
  const taskControlsBtnRef = useRef<HTMLButtonElement>(null);
  const topPanelFrameRef = useRef<HTMLDivElement>(null);
  const autoFocusedTopPanelRef = useRef<TopPanel | null>(null);
  const projectHoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectPanelOpenedByHoverRef = useRef(false);

  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);

  const handleSystemPromptChange = useCallback((prompt: string | null) => {
    setSystemPrompt(prompt);
  }, []);

  const handleSystemPromptSaved = useCallback(() => {
    setSystemPrompt(null);
    setSessionKey((key) => key + 1);
  }, []);

  // Session stats (tokens + cost) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const handleSessionStatsChange = useCallback((stats: SessionStatsInfo | null) => {
    setSessionStats(stats);
  }, []);
  const [copiedSessionField, setCopiedSessionField] = useState<SessionCopyField | null>(null);
  const sessionCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [projectPathCopied, setProjectPathCopied] = useState(false);
  const projectPathCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopySessionField = useCallback((field: SessionCopyField, value: string) => {
    void copyText(value).then(() => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
      setCopiedSessionField(field);
      sessionCopyTimerRef.current = setTimeout(() => setCopiedSessionField(null), 1400);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
      if (projectPathCopyTimerRef.current) clearTimeout(projectPathCopyTimerRef.current);
    };
  }, []);

  // Context usage — populated by ChatWindow, displayed in top bar
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const handleContextUsageChange = useCallback((usage: ContextUsage | null) => {
    setContextUsage(usage);
  }, []);

  const handleSendCompanionPhrase = useCallback((text: string) => (
    chatInputRef.current?.sendText(text) ?? false
  ), []);

  const handleSelectCompanionPet = useCallback((petId: string) => {
    setCompanionPreferences((current) => ({ ...current, selectedPetId: petId }));
  }, [setCompanionPreferences]);

  const toggleCompanion = useCallback(() => {
    setCompanionPreferences((current) => ({ ...current, open: !current.open }));
  }, [setCompanionPreferences]);

  // Single active panel — only one dropdown open at a time
  const [activeTopPanel, setActiveTopPanel] = useState<TopPanel | null>(null);
  useFocusTrap(topPanelFrameRef, activeTopPanel !== null, {
    onEscape: () => setActiveTopPanel(null),
  });
  const [topPanelPos, setTopPanelPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const [taskControls, setTaskControls] = useState<TaskControls | null>(null);
  const [sessionCapabilities, setSessionCapabilities] = useState<SessionCapabilitiesState | null>(null);

  const toggleTopPanel = useCallback((panel: TopPanel) => {
    if (isMobile) setSidebarOpen(false);
    projectPanelOpenedByHoverRef.current = false;
    setActiveTopPanel((cur) => cur === panel ? null : panel);
  }, [isMobile]);

  const cancelProjectHoverClose = useCallback(() => {
    if (projectHoverCloseTimerRef.current) clearTimeout(projectHoverCloseTimerRef.current);
    projectHoverCloseTimerRef.current = null;
  }, []);

  const openProjectPanelOnHover = useCallback(() => {
    if (isMobile) return;
    cancelProjectHoverClose();
    projectPanelOpenedByHoverRef.current = true;
    setActiveTopPanel("project");
  }, [cancelProjectHoverClose, isMobile]);

  const closeProjectPanelAfterHover = useCallback(() => {
    if (isMobile) return;
    cancelProjectHoverClose();
    projectHoverCloseTimerRef.current = setTimeout(() => {
      projectHoverCloseTimerRef.current = null;
      setActiveTopPanel((current) => current === "project" ? null : current);
    }, 120);
  }, [cancelProjectHoverClose, isMobile]);

  useEffect(() => () => cancelProjectHoverClose(), [cancelProjectHoverClose]);

  const openSettings = useCallback((key: SettingsKey = "general", itemId?: string) => {
    workspaceNavigationVersionRef.current++;
    setSettingsItemId(itemId);
    setActiveTopPanel(null);
    if (isMobile) setSidebarOpen(false);
    setSettingsKey(key);
    setSettingsDialogOpen(true);
  }, [isMobile]);
  useEffect(() => {
    const open = () => openSettings("conversation", "conversation.replySuggestions");
    window.addEventListener("piora:open-reply-settings", open);
    return () => window.removeEventListener("piora:open-reply-settings", open);
  }, [openSettings]);

  const openHistoryLink = answerNavigation.openLink;
  useEffect(() => {
    const settings = (event: Event) => {
      const destination: unknown = (event as CustomEvent).detail;
      openSettings("browser", typeof destination === "string" && ["vault", "passwordManager", "contacts", "downloads", "history", "devices"].includes(destination) ? "browser.page." + destination : undefined);
    };
    const history = (event: Event) => {
      const url = (event as CustomEvent).detail;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return;
      setSettingsDialogOpen(false);
      openHistoryLink(url);
    };
    window.addEventListener("piora:browser-settings", settings);
    window.addEventListener("piora:browser-history-open", history);
    return () => {
      window.removeEventListener("piora:browser-settings", settings);
      window.removeEventListener("piora:browser-history-open", history);
    };
  }, [openHistoryLink, openSettings]);

  const openModelsSettings = useCallback((target?: ModelSettingsFocusTarget) => {
    setModelsFocus(target ?? null);
    openSettings("models");
  }, [openSettings]);

  useEffect(() => {
    const onOpenModelsEvent = (event: Event) => {
      const detail = (event as CustomEvent<ModelSettingsFocusTarget | undefined>).detail;
      openModelsSettings(detail);
    };
    window.addEventListener("piora:open-models", onOpenModelsEvent);
    return () => window.removeEventListener("piora:open-models", onOpenModelsEvent);
  }, [openModelsSettings]);

  const openSessionStatsPanel = useCallback(() => {
    if (isMobile) setSidebarOpen(false);
    setActiveTopPanel("session");
  }, [isMobile]);

  useEffect(() => {
    if (activeTopPanel !== "session" || !selectedSession?.id) return;
    const controller = new AbortController();
    void fetch("/api/sessions/" + encodeURIComponent(selectedSession.id) + "/stats", { signal: controller.signal })
      .then(response => response.ok ? response.json() as Promise<SessionStatsInfo> : null)
      .then(stats => { if (stats && !controller.signal.aborted) setSessionStats(stats); })
      .catch(() => {});
    return () => controller.abort();
  }, [activeTopPanel, selectedSession?.id]);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) setActiveTopPanel(null);
    const nextOpen = !sidebarOpen;
    if (rightPanelOverlayMode && nextOpen) setRightPanelOpen(false);
    setSidebarOpen(nextOpen);
  }, [isMobile, rightPanelOverlayMode, sidebarOpen, setRightPanelOpen]);

  const handleToggleActivity = useCallback(() => {
    if (!sidebarOpen) handleSidebarToggle();
    sessionSidebarRef.current?.toggleActivityView(sidebarOpen ? undefined : true);
  }, [handleSidebarToggle, sidebarOpen]);

  const handleOpenProjectPicker = useCallback(() => {
    setActiveTopPanel(null);
    sessionSidebarRef.current?.openProjectPicker();
  }, []);

  const openAutomation = useCallback((automationId: string) => {
    setSelectedAutomationId(automationId);
    setRightPanelTab("automation");
    setRightPanelOpen(true);
  }, [setRightPanelOpen, setRightPanelTab]);

  useEffect(() => {
    if (!rightPanelOpen || rightPanelTab !== "automation") setSelectedAutomationId(null);
  }, [rightPanelOpen, rightPanelTab]);

  useEffect(() => {
    if (!activeTopPanel || !topBarRef.current) return;
    const update = () => {
      const topBarRect = topBarRef.current!.getBoundingClientRect();
      const compactMenuButton = activeTopPanel === "project"
        ? projectBtnRef.current
        : activeTopPanel === "taskControls"
          ? taskControlsBtnRef.current
          : activeTopPanel === "system"
            ? taskControlsBtnRef.current
            : null;
      if (compactMenuButton && !isMobile) {
        const buttonRect = compactMenuButton.getBoundingClientRect();
        const menuWidth = activeTopPanel === "project"
          ? PROJECT_MENU_WIDTH
          : activeTopPanel === "language"
            ? LANGUAGE_MENU_WIDTH
            : activeTopPanel === "system"
              ? SYSTEM_PROMPT_MENU_WIDTH
              : TASK_CONTROLS_MENU_WIDTH;
        const horizontalInset = 6;
        const width = Math.min(menuWidth, Math.max(0, topBarRect.width - horizontalInset * 2));
        const leftInViewport = Math.min(
          Math.max(buttonRect.left, topBarRect.left + horizontalInset),
          topBarRect.right - width - horizontalInset,
        );
        setTopPanelPos({
          top: topBarRect.height + 6,
          left: leftInViewport - topBarRect.left,
          width,
        });
        return;
      }
      if (activeTopPanel === "language" && !isMobile) {
        const horizontalInset = 6;
        const width = Math.min(LANGUAGE_MENU_WIDTH, Math.max(0, topBarRect.width - horizontalInset * 2));
        setTopPanelPos({
          top: topBarRect.height + 6,
          left: Math.max(horizontalInset, topBarRect.width - width - horizontalInset),
          width,
        });
        return;
      }
      setTopPanelPos({ top: topBarRect.height + 6, left: 6, width: Math.max(0, topBarRect.width - 12) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarRef.current);
    if (projectBtnRef.current) ro.observe(projectBtnRef.current);
    if (taskControlsBtnRef.current) ro.observe(taskControlsBtnRef.current);
    return () => ro.disconnect();
  }, [activeTopPanel, isMobile]);

  useEffect(() => {
    if (!activeTopPanel) {
      autoFocusedTopPanelRef.current = null;
      return;
    }
    if (
      activeTopPanel !== "project"
      && activeTopPanel !== "taskControls"
      && activeTopPanel !== "language"
    ) return;
    if (activeTopPanel === "project" && projectPanelOpenedByHoverRef.current) return;
    if (!topPanelPos || autoFocusedTopPanelRef.current === activeTopPanel) return;

    const frame = window.requestAnimationFrame(() => {
      if (autoFocusedTopPanelRef.current === activeTopPanel) return;
      const firstItem = topPanelFrameRef.current?.querySelector<HTMLElement>(
        '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled]), button:not([disabled])',
      );
      if (!firstItem) return;
      // preventScroll: opening a menu must never scroll the page/scroll
      // containers — otherwise the whole window visibly jumps at the bottom.
      firstItem.focus({ preventScroll: true });
      autoFocusedTopPanelRef.current = activeTopPanel;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTopPanel, topPanelPos]);

  useEffect(() => {
    if (!activeTopPanel) return;
    const focusItems = () => Array.from(
      topPanelFrameRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], button:not([disabled])') ?? [],
    ).filter((item) => !item.hasAttribute("disabled"));
    const restoreTriggerFocus = () => {
      if (activeTopPanel === "project") projectBtnRef.current?.focus({ preventScroll: true });
      if (activeTopPanel === "taskControls") taskControlsBtnRef.current?.focus({ preventScroll: true });
    };
    const closePanel = () => {
      setActiveTopPanel(null);
      restoreTriggerFocus();
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const frame = topPanelFrameRef.current;
      if (frame?.contains(target) || topBarRef.current?.contains(target)) return;
      setActiveTopPanel(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = focusItems();
      if (items.length === 0) return;
      event.preventDefault();
      const activeIndex = items.indexOf(document.activeElement as HTMLElement);
      const nextIndex = event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? (activeIndex + 1 + items.length) % items.length
            : (activeIndex - 1 + items.length) % items.length;
      items[nextIndex]?.focus();
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeTopPanel]);

  // Right panel — file tabs only
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(null);
  const [closedFileTabs, setClosedFileTabs] = useState<Tab[]>([]);
  const hasDirtyFileTabs = fileTabs.some((tab) => tab.isDirty);
  const reopenableClosedFileTab = useMemo(
    () => findReopenableFileTab(closedFileTabs, fileTabs),
    [closedFileTabs, fileTabs],
  );

  useEffect(() => {
    if (!hasDirtyFileTabs) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasDirtyFileTabs]);

  const handleFileDirtyChange = useCallback((tabId: string, dirty: boolean) => {
    setFileTabs((currentTabs) => {
      const target = currentTabs.find((tab) => tab.id === tabId);
      if (!target || Boolean(target.isDirty) === dirty) return currentTabs;
      return currentTabs.map((tab) => tab.id === tabId ? { ...tab, isDirty: dirty } : tab);
    });
  }, []);

  const confirmDiscardFileTabs = useCallback(async (tabs: readonly Tab[]) => {
    const dirtyTabs = tabs.filter((tab) => tab.isDirty);
    if (dirtyTabs.length === 0) return true;
    return await requestConfirmation({
      title: translate("files.discardTitle"),
      message: dirtyTabs.length === 1
        ? translate("files.discardUnsavedFile", { name: dirtyTabs[0].label })
        : translate("files.discardUnsavedFiles", { count: dirtyTabs.length }),
      confirmLabel: translate("files.discard"),
      tone: "danger",
    });
  }, [translate]);

  // Same @mention format as the chat input's @ autocomplete, so the agent's
  // read tool resolves it the same way (it strips the @ prefix).
  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    chatInputRef.current?.insertText(buildAtMentionText(relativePath, isDir));
  }, []);

  const handleAtMentions = useCallback((relativePaths: string[]) => {
    const mentions = buildFileAtMentionsText(relativePaths);
    if (mentions) chatInputRef.current?.insertText(mentions);
  }, []);

  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    chatInputRef.current?.insertText(buildFileLineMentionText(relativePath, startLine, endLine));
  }, []);

  const initialSessionId = initialNavigation.sessionId;
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  const [activeProjectRoot, setActiveProjectRoot] = useState<string | null>(null);
  const activeProjectRootRef = useRef<string | null>(null);
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId && !initialRoomId);
  // Suppresses sessionKey bump in handleCwdChange during the initial URL restore
  const suppressCwdBumpRef = useRef(false);
  const workspaceNavigationVersionRef = useRef(0);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdBumpRef.current = true;
        setNewSessionCwd(data.cwd);
        setNewSessionInitialModel(null);
        setNewSessionInitialPrompt(null);
        setInitialCwdStatus("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [initialNavigation]);

  const handleCwdChange = useCallback(async (cwd: string | null, projectRoot?: string | null) => {
    const proposedProject = projectRoot ?? cwd;
    const cwdBelongsToSelectedSession = selectedSession?.cwd === cwd || (cwd !== null && cwd === newSessionCwd)
      || cwd === null && Boolean(selectedSession && (selectedSession.projectless || isProjectlessChatCwd(selectedSession.cwd)));
    const cwdBelongsToSelectedRoom = Boolean(selectedRoom?.projectRoot && proposedProject
      && selectedRoom.projectRoot.toLocaleLowerCase() === proposedProject.toLocaleLowerCase());
    // A delayed sidebar synchronization is part of the previous committed
    // selection, not a new navigation that may cancel the user's next pick.
    const navigationVersion = cwdBelongsToSelectedSession || cwdBelongsToSelectedRoom
      ? workspaceNavigationVersionRef.current : ++workspaceNavigationVersionRef.current;
    // Skip if cwd is null (initial mount).
    if (!cwd) { setActiveCwd(null); return; }
    const newProject = projectRoot ?? cwd;
    const currentProject = activeProjectRootRef.current
      ?? selectedRoom?.projectRoot
      ?? (selectedSession ? (selectedSession.projectRoot ?? selectedSession.cwd) : null);
    // Selecting a session in another project updates the session and sidebar
    // cwd in the same React event. The following cwd notification synchronizes
    // that selected session; it must not turn the transition into an empty chat.
    const cwdBelongsToCurrentSelection = cwdBelongsToSelectedSession || cwdBelongsToSelectedRoom;
    const dirtyTabs = fileTabs.filter((tab) => tab.isDirty);
    let keepDirtyTabs = false;
    if (currentProject !== null && currentProject !== newProject && dirtyTabs.length > 0) {
      keepDirtyTabs = !await requestConfirmation({
        title: translate("files.discardTitle"),
        message: translate("files.discardBeforeSwitch", { count: dirtyTabs.length, countSuffix: dirtyTabs.length === 1 ? "" : "s" }),
        confirmLabel: translate("files.discard"),
        tone: "danger",
      });
    }
    // A file-discard question can outlive this transition. A later session,
    // room or project choice owns the workspace, including its files and URL.
    if (navigationVersion !== workspaceNavigationVersionRef.current) return;
    setActiveCwd(cwd);
    activeProjectRootRef.current = newProject;
    setActiveProjectRoot(newProject);
    let restored = parseWorkspaceContinuity(null, newProject);
    try {
      restored = parseWorkspaceContinuity(
        window.localStorage.getItem(workspaceContinuityStorageKey(newProject)),
        newProject,
      );
    } catch {
      // Workspace navigation still works when browser storage is unavailable.
    }

    // Keep the project identity in sync during the initial URL restore without
    // remounting the just-created or restored chat.
    if (suppressCwdBumpRef.current) {
      suppressCwdBumpRef.current = false;
      setFileTabs(restored.tabs);
      setActiveFileTabId(restored.activeTabId);
      return;
    }
    // Worktrees of one repo share a project root. Moving the effective cwd
    // within the same project (e.g. switching worktree, or clicking a session
    // that lives in another worktree) must not close the open session.
    if (currentProject === newProject) {
      return;
    }
    // Close any session that belongs to a different project — it no longer
    // matches the selected project directory.
    if (!cwdBelongsToCurrentSelection) {
      setSelectedSession(null);
      setSelectedRoom(null);
      setNewSessionInitialModel(null);
      setNewSessionInitialPrompt(null);
      setNewSessionCwd((prev) => {
        if (prev && prev !== cwd) return null;
        return prev;
      });
      setSessionKey((k) => k + 1);
    }
    setSystemPrompt(null);
    setActiveTopPanel(null);
    const retainedTabs = keepDirtyTabs ? dirtyTabs : [];
    const retainedIds = new Set(retainedTabs.map((tab) => tab.id));
    const restoredTabs = restored.tabs.filter((tab) => !retainedIds.has(tab.id));
    const nextTabs: Tab[] = [...retainedTabs, ...restoredTabs];
    const nextActiveId = activeFileTabId && retainedIds.has(activeFileTabId)
      ? activeFileTabId
      : restored.activeTabId && nextTabs.some((tab) => tab.id === restored.activeTabId)
        ? restored.activeTabId
        : nextTabs.at(-1)?.id ?? null;
    setFileTabs(nextTabs);
    setActiveFileTabId(nextActiveId);
    if (!cwdBelongsToCurrentSelection) {
      replaceUrlWithoutNextNavigation("/");
    }
  }, [setSelectedRoom, activeFileTabId, fileTabs, newSessionCwd, selectedRoom, selectedSession, translate]);

  useEffect(() => {
    if (!activeProjectRoot) return;
    try {
      const key = workspaceContinuityStorageKey(activeProjectRoot);
      const persistedTabs = fileTabs
        .filter((tab) => tab.kind !== "inline-html")
        .map((tab) => ({
          id: tab.id,
          label: tab.label,
          filePath: tab.filePath,
          cwd: tab.cwd ?? activeProjectRoot,
          initialDisplayMode: tab.initialDisplayMode,
          revealLine: tab.revealLine,
          revealColumn: tab.revealColumn,
        }));
      const persistedActiveId = activeFileTabId && persistedTabs.some((tab) => tab.id === activeFileTabId)
        ? activeFileTabId
        : persistedTabs.at(-1)?.id ?? null;
      const previous = window.localStorage.getItem(key);
      const next = updateWorkspaceContinuity(
        previous,
        activeProjectRoot,
        { tabs: persistedTabs, activeTabId: persistedActiveId },
      );
      if (previous !== next) window.localStorage.setItem(key, next);
    } catch {
      // Open files remain usable even when localStorage is blocked or full.
    }
  }, [activeFileTabId, activeProjectRoot, fileTabs]);

  const handleSelectSession = useCallback(async (session: SessionInfo, isRestore = false, entryId?: string, focusComposer = true) => {
    const navigationVersion = ++workspaceNavigationVersionRef.current;
    setSettingsDialogOpen(false);
    if (!isRestore) { setHistoryDialogOpen(false); setHistoryLocation({ open: false, leafId: null, entryId: null }); }
    setSelectedRoom(null);
    setLauncherRequest(null);
    // Moving the active chat preserves its id but changes the workspace and
    // requires the same reload as selecting a session in another project.
    const moved = selectedSession?.id === session.id && !!session.cwd && (selectedSession.cwd !== session.cwd
      || Boolean(selectedSession.projectless) !== Boolean(session.projectless));
    if (!isRestore && !moved && selectedSessionIdRef.current === session.id) {
      setActiveTopPanel(null);
      if (entryId) setFocusedEntryId(entryId);
      replaceUrlWithoutNextNavigation(`?session=${encodeURIComponent(session.id)}${entryId ? `&entry=${encodeURIComponent(entryId)}` : ""}`);
      return true;
    }
    setNewSessionCwd(null);
    setNewSessionInitialModel(null);
    setNewSessionInitialPrompt(null);
    selectedSessionIdRef.current = session.id;
    setSelectedSession(session);
    if (!isRestore) setFocusedEntryId(entryId ?? null);
    setSessionKey((k) => k + 1);
    setSystemPrompt(null);
    setInitialSessionRestored(true);
    // On mobile, collapse the overlay drawer so the chat is revealed after pick.
    if (isMobile && !isRestore) setSidebarOpen(false);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar
      suppressCwdBumpRef.current = true;
    }
    // History restoration already has the requested URL; do not rewrite it.
    if (!isRestore) {
      replaceUrlWithoutNextNavigation(`?session=${encodeURIComponent(session.id)}${entryId ? `&entry=${encodeURIComponent(entryId)}` : ""}`);
      // Session changes remount ChatWindow. Restore focus after that mount so
      // dismissing a native dialog or leaving a streaming session can never
      // strand keyboard input on the old, detached composer.
      if (focusComposer) window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (workspaceNavigationVersionRef.current === navigationVersion) chatInputRef.current?.focus();
        });
      });
    }
    return true;
  }, [setSelectedRoom, isMobile, selectedSession?.id, selectedSession?.cwd, selectedSession?.projectless]);

  const closeSubagent = useCallback(() => {
    if (subagentFocus.current) subagentFocus.current.restore = true;
    setSubagentSelection(undefined);
  }, []);

  const openSubagent = useCallback((selection: SubagentSelection, openerId: string) => {
    if (selectedSessionIdRef.current !== selection.parentSessionId) return;
    workspaceNavigationVersionRef.current++;
    subagentFocus.current = { openerId, restore: false };
    setSubagentSelection(selection);
  }, []);

  const continueSubagentInChat = useCallback((record: SubagentDetail) => {
    const prompt = buildContinueSubagentPrompt(record, locale);
    chatInputRef.current?.prependText(prompt);
    if (rightPanelOverlayMode || isMobile) setSubagentSelection(undefined);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [locale, rightPanelOverlayMode, isMobile]);

  const openSidebarSubagent = useCallback(async (session: SessionInfo, agentId: string, openerId: string) => {
    if (selectedSessionIdRef.current !== session.id) {
      const version = workspaceNavigationVersionRef.current + 1;
      if (!await handleSelectSession(session, false, undefined, false) || workspaceNavigationVersionRef.current !== version) return;
    } else workspaceNavigationVersionRef.current++;
    subagentFocus.current = { openerId, restore: false };
    setSubagentSelection({ parentSessionId: session.id, agentId });
  }, [handleSelectSession]);

  useEffect(() => {
    const focus = subagentFocus.current;
    if (subagentSelection || !focus?.restore) return;
    subagentFocus.current = null;
    // Restored history and virtualized rows can replace the trigger while details are open.
    const opener = document.getElementById(focus.openerId);
    if (opener?.getClientRects().length && !opener.closest("[inert]")) opener.focus({ preventScroll: true });
    else chatInputRef.current?.focus();
  }, [subagentSelection]);

  useEffect(() => {
    if (subagentSelection && (selectedRoom || subagentSelection.parentSessionId !== selectedSession?.id)) {
      setSubagentSelection(undefined);
    }
  }, [selectedRoom, selectedSession?.id, subagentSelection]);

  const handleSelectSearchResult = useCallback((session: SessionInfo, entryId: string) => {
    void handleSelectSession(session, false, entryId);
  }, [handleSelectSession]);

  const resolveNavigationSession = useCallback(async (id: string, signal?: AbortSignal) => {
    return sessionSidebarRef.current?.findSession(id) ?? (await fetchSessionMetadata([id], signal))[0];
  }, []);

  useEffect(() => {
    let controller: AbortController | null = null;
    const restore = () => {
      controller?.abort(); controller = null;
      const navigationVersion = ++workspaceNavigationVersionRef.current;
      const requestedUrl = window.location.search;
      const params = new URLSearchParams(window.location.search);
      const location = readHistoryLocation(params);
      setHistoryLocation(location); setHistoryDialogOpen(location.open);
      const id = params.get("session");
      if (!id || id === selectedSessionIdRef.current) return;
      controller = new AbortController();
      const active = controller;
      void resolveNavigationSession(id, active.signal)
        .then(session => { if (!active.signal.aborted && navigationVersion === workspaceNavigationVersionRef.current && window.location.search === requestedUrl && session) void handleSelectSession(session, true); })
        .catch(() => {});
    };
    window.addEventListener("popstate", restore);
    return () => { controller?.abort(); window.removeEventListener("popstate", restore); };
  }, [handleSelectSession, resolveNavigationSession]);

  const openNotificationSession = useCallback(async (rawSessionId: unknown) => {
    const sessionId = sanitizeNotificationSessionId(rawSessionId);
    if (!sessionId) return;
    try {
      const version = ++workspaceNavigationVersionRef.current;
      const session = await resolveNavigationSession(sessionId);
      if (version !== workspaceNavigationVersionRef.current) return;
      if (!session) throw new Error(`Session ${sessionId} is no longer available.`);
      handleSelectSession(session);
      setRefreshKey((key) => key + 1);
    } catch (error) {
      console.warn("Unable to open the notification Session:", error);
    }
  }, [handleSelectSession, resolveNavigationSession]);

  useEffect(() => {
    const unsubscribeDesktop = window.piDesktop?.onNotificationSession?.((sessionId) => {
      void openNotificationSession(sessionId);
    });
    const handleBrowserNotification = (event: Event) => {
      void openNotificationSession((event as CustomEvent<unknown>).detail);
    };
    window.addEventListener(NOTIFICATION_SESSION_EVENT, handleBrowserNotification);
    return () => {
      unsubscribeDesktop?.();
      window.removeEventListener(NOTIFICATION_SESSION_EVENT, handleBrowserNotification);
    };
  }, [openNotificationSession]);

  const handleNewSession = useCallback((
    _sessionId: string,
    cwd: string,
    initialModel?: { provider: string; modelId: string },
    initialPrompt?: NewSessionInitialPrompt | null,
  ) => {
    workspaceNavigationVersionRef.current++;
    setSettingsDialogOpen(false);
    setSelectedRoom(null);
    setSelectedSession(null);
    setLauncherRequest(null);
    setNewSessionCwd(cwd);
    setNewSessionInitialModel(initialModel ?? null);
    setNewSessionInitialPrompt(initialPrompt ?? null);
    setSessionKey((k) => k + 1);
    setSystemPrompt(null);
    setActiveTopPanel(null);
    if (isMobile) setSidebarOpen(false);
    replaceUrlWithoutNextNavigation("/");
  }, [setSelectedRoom, isMobile]);

  const handleRequestNewSession = useCallback((project?: ProjectChoice) => {
    workspaceNavigationVersionRef.current++;
    setSettingsDialogOpen(false);
    setSelectedRoom(null);
    setSelectedSession(null);
    setNewSessionCwd(null);
    setNewSessionInitialModel(null);
    setNewSessionInitialPrompt(null);
    setLauncherRequest((previous) => project ? { key: (previous?.key ?? 0) + 1, project } : null);
    setOnboardingProjectCwd(project?.cwd ?? null);
    setOnboardingProjectPickerRequestKey(0);
    setInitialCwdError(null);
    setInitialCwdStatus("idle");
    setInitialSessionRestored(true);
    setSessionKey((key) => key + 1);
    setSystemPrompt(null);
    setActiveTopPanel(null);
    if (isMobile) setSidebarOpen(false);
    replaceUrlWithoutNextNavigation("/");
  }, [setSelectedRoom, isMobile]);

  const handleNewSessionLaunch = useCallback((request: NewSessionLaunch) => {
    if (request.projectRoot) {
      const currentProject = activeProjectRootRef.current;
      // Let the sidebar's cwd transition handle unsaved files when a draft changes projects.
      if (!currentProject || currentProject === request.projectRoot || !fileTabs.some(tab => tab.isDirty)) {
        if (activeCwd !== request.cwd) suppressCwdBumpRef.current = true;
        activeProjectRootRef.current = request.projectRoot;
        setActiveProjectRoot(request.projectRoot);
        setActiveCwd(request.cwd);
      } else {
        suppressCwdBumpRef.current = false;
      }
    } else {
      activeProjectRootRef.current = null;
      setActiveProjectRoot(null);
      setActiveCwd(null);
    }
    handleNewSession(`project-picker-${Date.now()}`, request.cwd, request.model, request.prompt);
  }, [activeCwd, fileTabs, handleNewSession]);

  const claimNewSessionInitialPrompt = useCallback((promptId: string): boolean => {
    if (lastClaimedInitialPromptRef.current === promptId) return false;
    lastClaimedInitialPromptRef.current = promptId;
    setNewSessionInitialPrompt((current) => current?.id === promptId ? null : current);
    return true;
  }, []);

  const handleSelectRoom = useCallback((room: CollaborationRoom, isRestore = false) => {
    workspaceNavigationVersionRef.current++;
    setSettingsDialogOpen(false);
    setSelectedSession(null);
    setLauncherRequest(null);
    setNewSessionCwd(null);
    setNewSessionInitialModel(null);
    setNewSessionInitialPrompt(null);
    setSelectedRoom(room);
    setSessionKey((key) => key + 1);
    setSystemPrompt(null);
    setActiveTopPanel(null);
    setInitialSessionRestored(true);
    if (isMobile && !isRestore) setSidebarOpen(false);
    if (!isRestore) replaceUrlWithoutNextNavigation(`?room=${encodeURIComponent(room.id)}`);
  }, [setSelectedRoom, isMobile]);

  const handleRoomDeleted = useCallback((roomId: string) => {
    setRefreshKey((key) => key + 1);
    if (!clearDeletedRoom(roomId)) return;
    setSessionKey((key) => key + 1);
    setSystemPrompt(null);
    replaceUrlWithoutNextNavigation("/");
  }, [clearDeletedRoom]);

  const handleRoomBrowser = useCallback((sessionId: string, options?: { automatic?: boolean }) => {
    if (!selectedRoom?.members.some((member) => member.binding.sessionId === sessionId)) return;
    if (options?.automatic && (!rightPanelOpen || (roomBrowser?.roomId === selectedRoom.id && roomBrowser.manual))) return;
    setRoomBrowser({ roomId: selectedRoom.id, sessionId, manual: !options?.automatic });
    setRightPanelTab("browser");
    setRightPanelOpen(true);
  }, [rightPanelOpen, roomBrowser, selectedRoom, setRightPanelOpen, setRightPanelTab]);

  const handleOpenDesktopUpdate = useCallback(() => {
    if (desktopUpdateInstallPendingRef.current) return;
    setDesktopUpdateDialogOpen(true);
    if (desktopUpdateState?.status !== "available") return;
    void window.piDesktop?.downloadUpdate?.().then((state) => {
      if (state) setDesktopUpdateState(state);
    });
  }, [desktopUpdateState?.status]);

  const handleRetryDesktopUpdate = useCallback(() => {
    void window.piDesktop?.checkForUpdates?.().then((state) => {
      if (state) setDesktopUpdateState(state);
    });
  }, []);

  const handleInstallDesktopUpdate = useCallback(async () => {
    if (!window.piDesktop?.installUpdate || desktopUpdateInstallPendingRef.current) return;
    desktopUpdateInstallPendingRef.current = true;
    setDesktopUpdateDialogOpen(false);
    try {
      const started = await window.piDesktop.installUpdate();
      if (!started) setDesktopUpdateDialogOpen(true);
    } catch (error) {
      setDesktopUpdateState((current) => current ? {
        ...current,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      } : current);
      setDesktopUpdateDialogOpen(true);
    } finally {
      desktopUpdateInstallPendingRef.current = false;
    }
  }, []);

  // Native Electron menus stay deliberately thin: the renderer owns all
  // application state and receives only a small action name from preload.
  useEffect(() => {
    const unsubscribe = window.piDesktop?.onMenuAction?.((action) => {
      switch (action) {
        case "new-session":
          handleRequestNewSession();
          break;
        case "choose-project":
          handleOpenProjectPicker();
          break;
        case "toggle-sidebar":
          handleSidebarToggle();
          break;
        case "activity-view":
          handleToggleActivity();
          break;
        case "toggle-files":
          setRightPanelOpen((open) => !open);
          break;
        case "open-commands":
          setRightPanelTab("commands");
          setRightPanelOpen(true);
          break;
        case "open-review":
          setRightPanelTab("review");
          setRightPanelOpen(true);
          break;
        case "harmony-workbench":
          setRightPanelTab("harmony");
          setRightPanelOpen(true);
          break;
        case "open-browser":
          setRightPanelTab("browser");
          setRightPanelOpen(true);
          break;
        case "search-chats":
          sessionSidebarRef.current?.openConversationSearch();
          break;
        case "settings":
          openSettings();
          break;
        case "models":
          openSettings("models");
          break;
        case "skills":
          openSettings("skills");
          break;
        case "plugins":
          openSettings("plugins");
          break;
        case "appearance":
          openSettings("appearance");
          break;
        case "language":
          openSettings("appearance", "language");
          break;
        case "toggle-companion":
          toggleCompanion();
          break;
        case "hide-companion":
          setCompanionOpen(false);
          break;
        case "companion-settings":
          openSettings("companion");
          break;
        case "open-update":
          handleOpenDesktopUpdate();
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [handleOpenDesktopUpdate, handleOpenProjectPicker, handleRequestNewSession, handleSidebarToggle, handleToggleActivity, openSettings, setCompanionOpen, setRightPanelOpen, setRightPanelTab, toggleCompanion]);

  // Electron's titleBarOverlay does not make the browser-only
  // `(display-mode: window-controls-overlay)` media query true. Use the
  // preload bridge as the authoritative desktop-runtime signal so the real
  // packaged window gets draggable regions and native-control safe areas.
  useEffect(() => {
    setDesktopChrome(Boolean(window.piDesktop));
    const enabled = window.localStorage.getItem("piora-global-shortcut-enabled") === "true";
    setGlobalShortcutEnabled(enabled);
    if (enabled) void window.piDesktop?.setGlobalShortcut?.(true);
  }, []);

  useEffect(() => {
    const bridge = window.piDesktop;
    if (!bridge?.getUpdateState || !bridge.onUpdateState) return;
    let active = true;
    void bridge.getUpdateState().then((state) => {
      if (active && state) setDesktopUpdateState(state);
    });
    const unsubscribe = bridge.onUpdateState((state) => {
      if (active) setDesktopUpdateState(state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const toggleGlobalShortcut = useCallback(async () => {
    const next = !globalShortcutEnabled;
    const accepted = await window.piDesktop?.setGlobalShortcut?.(next);
    if (accepted === false) return;
    setGlobalShortcutEnabled(next);
    window.localStorage.setItem("piora-global-shortcut-enabled", String(next));
  }, [globalShortcutEnabled]);

  useEffect(() => {
    if (!desktopChrome) return;
    void window.piDesktop?.setCompanionWindowVisible?.(companionOpen);
  }, [companionOpen, desktopChrome]);

  useEffect(() => {
    if (!desktopChrome) return;
    void window.piDesktop?.setCompanionWindowAlwaysOnTop?.(companionAlwaysOnTop);
  }, [companionAlwaysOnTop, desktopChrome]);

  useEffect(() => {
    if (!desktopChrome || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("pi-companion-runtime-v1");
    const publishActivity = () => channel.postMessage({
      type: "context",
      activity: companionActivity,
      rhythm: companionWorkRhythm,
      session: {
        cwd: selectedSession?.cwd ?? activeCwd ?? undefined,
        sessionId: selectedSession?.id,
        sessionTitle: selectedSession?.name || selectedSession?.firstMessage,
        status: companionActivity.status,
        stats: sessionStats,
        contextUsage,
      },
    });
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data && typeof event.data === "object" && (event.data as { type?: unknown }).type === "ready") {
        publishActivity();
      }
    };
    publishActivity();
    return () => channel.close();
  }, [activeCwd, companionActivity, companionWorkRhythm, contextUsage, desktopChrome, selectedSession, sessionStats]);

  const openDesktopMenu = useCallback(async (menu: DesktopMenuId, anchor: HTMLElement) => {
    const bridge = window.piDesktop?.openMenu;
    if (!bridge) return;
    const rect = anchor.getBoundingClientRect();
    setOpenDesktopMenuId(menu);
    try {
      await bridge(menu, rect.left, rect.bottom);
    } finally {
      setOpenDesktopMenuId(null);
    }
  }, []);

  // Esc remains a non-configurable safety shortcut for stopping an active run.
  useGlobalKeyboardShortcuts();

  // Client-built transient SessionInfo (new session / fork) lacks the
  // server-computed projectRoot, which the same-project check in
  // handleCwdChange relies on. Hydrate it from the session list so switching
  // worktrees right after creating a session doesn't close the chat.
  const hydrateSelectedSession = useCallback((sessionId: string) => {
    void fetchSessionMetadata([sessionId])
      .then(([full]) => {
        if (!full) return;
        setSelectedSession((prev) => (prev && prev.id === sessionId && !prev.projectRoot
          ? { ...full, ...(prev.name && !full.name ? { name: prev.name } : {}) }
          : prev));
      })
      .catch(() => {});
  }, []);

  const optimizeUnnamedSessionTitle = useCallback(async (sessionId: string, options?: { seedQuery?: string }) => {
    if (automaticTitleRequestsRef.current.has(sessionId)) return;
    automaticTitleRequestsRef.current.add(sessionId);
    try {
      const titleModel = readSessionTitleModel(window.localStorage);
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          onlyIfUnnamed: true,
          instructions: readSessionTitlePrompt(window.localStorage),
          ...(options?.seedQuery ? { seedQuery: options.seedQuery } : {}),
          ...(titleModel ?? {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!response.ok || !body.title?.trim()) throw new Error(body.error || `HTTP ${response.status}`);
      const title = body.title.trim();
      setSelectedSession((current) => current?.id === sessionId ? { ...current, name: title } : current);
      setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: title } : current);
      setRefreshKey((current) => current + 1);
    } catch (error) {
      // A later completed turn may retry a transient provider/network failure.
      automaticTitleRequestsRef.current.delete(sessionId);
      console.warn("Automatic session title optimization failed:", error);
    }
  }, []);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo) => {
    promoteDraftRightPanel(session.id);
    setNewSessionCwd(null);
    setNewSessionInitialModel(null);
    setNewSessionInitialPrompt(null);
    setSelectedSession(session);
    setRefreshKey((k) => k + 1);
    hydrateSelectedSession(session.id);
    replaceUrlWithoutNextNavigation(`?session=${encodeURIComponent(session.id)}`);
    if (!session.name?.trim()) {
      const seedQuery = extractEarlySessionTitleQuery(session.firstMessage);
      if (seedQuery) void optimizeUnnamedSessionTitle(session.id, { seedQuery });
    }
  }, [hydrateSelectedSession, optimizeUnnamedSessionTitle, promoteDraftRightPanel]);

  useEffect(() => {
    const running = new Set(runningTaskSnapshots.filter((snapshot) => snapshot.runtime !== "idle").map((snapshot) => snapshot.id));
    for (const id of titleRunningSessionsRef.current) {
      if (!running.has(id)) void optimizeUnnamedSessionTitle(id);
    }
    titleRunningSessionsRef.current = running;
  }, [runningTaskSnapshots, optimizeUnnamedSessionTitle]);

  // Recover missed completions after a reload and retry transient naming errors.
  useEffect(() => {
    if (!selectedSession || selectedSession.name?.trim() || selectedSession.messageCount < 2) return;
    const id = selectedSession.id;
    const retry = () => {
      if (!titleRunningSessionsRef.current.has(id)) void optimizeUnnamedSessionTitle(id);
    };
    const initial = window.setTimeout(retry, 1_000);
    const interval = window.setInterval(retry, 60_000);
    return () => { window.clearTimeout(initial); window.clearInterval(interval); };
  }, [selectedSession, optimizeUnnamedSessionTitle]);

  const handleAgentEnd = useCallback((sessionId: string) => {
    setExplorerRefreshKey((k) => k + 1);
    // The completed run may belong to a background or newly promoted session.
    // The endpoint checks the persisted name and protects manual renames.
    void optimizeUnnamedSessionTitle(sessionId);
    const taskTitle = selectedSession?.name
      || (activeCwd ? getFileName(activeCwd) || activeCwd : undefined);
    const projectRoot = selectedSession?.id === sessionId
      ? selectedSession.projectRoot ?? selectedSession.cwd
      : activeProjectRoot ?? activeCwd;
    if (!isProjectNotificationMuted(mutedProjectRoots, projectRoot)) {
      void notifyCompletion(taskTitle, sessionId);
    }
  }, [activeCwd, activeProjectRoot, mutedProjectRoots, notifyCompletion, optimizeUnnamedSessionTitle, selectedSession]);

  const handleTaskControlsChange = useCallback((controls: TaskControls | null) => {
    setTaskControls(controls);
  }, []);

  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const handleCloseRightPanel = useCallback(() => {
    setRightPanelOpen(false);
  }, [setRightPanelOpen]);

  const handleOpenShellSettings = useCallback(() => {
    setSettingsKey("shell");
    setSettingsDialogOpen(true);
  }, []);

  const handleGuideAgent = useCallback((prompt?: string) => {
    setRightPanelMaximized(false);
    if (selectedRoom) {
      roomWorkspaceRef.current?.guideMember(roomPanelMember?.binding.sessionId ?? null, prompt);
      return;
    }
    if (prompt?.trim()) chatInputRef.current?.prependText(prompt);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [selectedRoom, roomPanelMember?.binding.sessionId, setRightPanelMaximized]);

  const handleAutomationChanged = useCallback(() => {
    setSessionKey((key) => key + 1);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    workspaceNavigationVersionRef.current++;
    setHistoryDialogOpen(false);
    setHistoryLocation({ open: false, leafId: null, entryId: null });
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setNewSessionInitialModel(null);
    setNewSessionInitialPrompt(null);
    setSelectedSession((prev) => ({
      ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
    }));
    hydrateSelectedSession(newSessionId);
    replaceUrlWithoutNextNavigation(`?session=${encodeURIComponent(newSessionId)}`);
  }, [hydrateSelectedSession]);

  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
  }, []);

  const handleSessionDeleted = useCallback((deleted: SessionInfo, sessionIds: string[] = [deleted.id]) => {
    setRefreshKey((k) => k + 1);
    if (selectedSession && sessionIds.includes(selectedSession.id)) {
      workspaceNavigationVersionRef.current++;
      const cwd = selectedSession.cwd;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setNewSessionInitialModel(null);
      setNewSessionInitialPrompt(null);
      setSessionKey((k) => k + 1);
      setSystemPrompt(null);
      setActiveTopPanel(null);
      replaceUrlWithoutNextNavigation("/");
    }
  }, [selectedSession]);

  const chatWorkspaceCwd = selectedSession?.cwd ?? newSessionCwd;
  const isProjectlessConversation = selectedSession?.projectless === true || isProjectlessChatCwd(chatWorkspaceCwd);
  const launcherCwd = onboardingProjectCwd === undefined ? activeCwd : onboardingProjectCwd;
  const workspaceCwd = selectedRoom?.workspace.path ?? (isProjectlessConversation ? null : chatWorkspaceCwd ?? launcherCwd);
  useEffect(() => {
    if (selectedRoom || selectedSession || newSessionCwd) setOnboardingProjectCwd(undefined);
  }, [selectedRoom, selectedSession, newSessionCwd]);
  const activateFileTab = useCallback((tabId: string) => {
    setActiveFileTabId(tabId);
    setFilePaneLayout(layout => layout === "preview" ? layout : "split");
    setFileNavMode("tree");
    setRightPanelTab("files");
    setRightPanelOpen(true);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile, setRightPanelOpen, setRightPanelTab]);

  const handleOpenFile = useCallback((
    filePath: string,
    fileName: string,
    options?: FileTabOpenOptions,
  ) => {
    const tabId = `file:${filePath}`;
    setClosedFileTabs((current) => current.filter((tab) => tab.id !== tabId));
    setFileTabs((tabs) => openFileTab(tabs, { id: tabId, label: fileName, filePath, cwd: workspaceCwd ?? undefined }, options));
    activateFileTab(tabId);
  }, [activateFileTab, workspaceCwd]);

  const handleOpenLinkedFile = useCallback<OpenFileReference>((filePath, options) => {
    const cwd = selectedSession?.cwd ?? newSessionCwd ?? activeCwd ?? undefined;
    const reference = resolveFileReferenceTarget(filePath, cwd);
    if (!reference) {
      void showPioraMessage({ title: translate("fileReference.unavailable"), message: translate("fileReference.invalidPath", { path: filePath }), tone: "error", presentation: "notice", durationMs: 5000, actions: [{ id: "done", label: translate("i18n.close") }] });
      return;
    }
    const modeHint = options?.modeHint ?? (shouldDefaultChatFileToPreview(reference.filePath, reference.line) ? "preview" : undefined);
    const openInBuiltIn = (preferBuiltIn = false) => handleOpenFile(reference.filePath, getFileName(reference.filePath), {
      sourceSessionId: options?.sourceSessionId === undefined ? selectedSession?.id ?? null : options.sourceSessionId,
      ...(modeHint ? { modeHint } : {}),
      line: reference.line,
      column: reference.column,
      ...(preferBuiltIn ? { preferBuiltIn: true } : {}),
    });
    if (options?.preferBuiltIn) openInBuiltIn(true);
    else void openChatFile(reference.filePath, openInBuiltIn, translate);
  }, [activeCwd, handleOpenFile, newSessionCwd, selectedSession?.cwd, selectedSession?.id, translate]);

  const handleOpenInlineHtmlPreview = useCallback((payload: InlineHtmlPreviewPayload) => {
    setClosedFileTabs((current) => current.filter((tab) => tab.id !== payload.id));
    setFileTabs((tabs) => updateInlineHtmlTab(tabs, payload, true));
    setSubagentSelection(undefined);
    activateFileTab(payload.id);
  }, [activateFileTab]);

  const handleSyncInlineHtmlPreview = useCallback((payload: InlineHtmlPreviewPayload) => {
    setFileTabs((tabs) => updateInlineHtmlTab(tabs, payload, false));
  }, []);

  const handleCloseFileTab = useCallback(async (tabId: string) => {
    const closingIndex = fileTabs.findIndex((tab) => tab.id === tabId);
    if (closingIndex < 0) return;

    const closingTab = fileTabs[closingIndex];
    if (!await confirmDiscardFileTabs([closingTab])) return;

    const remaining = fileTabs.filter((tab) => tab.id !== tabId);
    setClosedFileTabs((current) => rememberClosedFileTabs(current, [closingTab]));
    setFileTabs(remaining);
    if (remaining.length === 0) setRightPanelOpen(false);
    if (activeFileTabId === tabId) {
      const nextIndex = Math.min(closingIndex, remaining.length - 1);
      setActiveFileTabId(nextIndex >= 0 ? remaining[nextIndex].id : null);
    }
  }, [activeFileTabId, confirmDiscardFileTabs, fileTabs, setRightPanelOpen]);

  const handleCloseOtherFileTabs = useCallback(async (tabId: string) => {
    const target = fileTabs.find((tab) => tab.id === tabId);
    if (!target) return;
    const closingTabs = tabsExcept(fileTabs, tabId);
    if (closingTabs.length === 0 || !await confirmDiscardFileTabs(closingTabs)) return;
    setClosedFileTabs((current) => rememberClosedFileTabs(current, closingTabs));
    setFileTabs([target]);
    setActiveFileTabId(tabId);
  }, [confirmDiscardFileTabs, fileTabs]);

  const handleCloseFileTabsToRight = useCallback(async (tabId: string) => {
    const targetIndex = fileTabs.findIndex((tab) => tab.id === tabId);
    if (targetIndex < 0) return;
    const closingTabs = tabsAfter(fileTabs, tabId);
    if (closingTabs.length === 0 || !await confirmDiscardFileTabs(closingTabs)) return;
    const remaining = fileTabs.slice(0, targetIndex + 1);
    setClosedFileTabs((current) => rememberClosedFileTabs(current, closingTabs));
    setFileTabs(remaining);
    if (!remaining.some((tab) => tab.id === activeFileTabId)) setActiveFileTabId(tabId);
  }, [activeFileTabId, confirmDiscardFileTabs, fileTabs]);

  const handleMoveFileTab = useCallback((tabId: string, targetIndex: number) => {
    setFileTabs((current) => moveFileTab(current, tabId, targetIndex));
  }, []);

  const handleReopenClosedFileTab = useCallback(() => {
    if (!reopenableClosedFileTab) return;
    setClosedFileTabs((current) => current.filter((tab) => tab.id !== reopenableClosedFileTab.id));
    setFileTabs((current) => current.some((tab) => tab.id === reopenableClosedFileTab.id)
      ? current
      : [...current, reopenableClosedFileTab]);
    activateFileTab(reopenableClosedFileTab.id);
  }, [activateFileTab, reopenableClosedFileTab]);

  useEffect(() => {
    const handleReopenShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== "t") return;
      if (!reopenableClosedFileTab) return;
      event.preventDefault();
      handleReopenClosedFileTab();
    };
    window.addEventListener("keydown", handleReopenShortcut);
    return () => window.removeEventListener("keydown", handleReopenShortcut);
  }, [handleReopenClosedFileTab, reopenableClosedFileTab]);

  const handleViewFullHistory = useCallback(() => {
    if (!selectedSession) return;
    historyReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActiveTopPanel(null);
    setHistoryLocation({ open: true, leafId: null, entryId: null });
    setHistoryDialogOpen(true);
    if (new URLSearchParams(window.location.search).get("view") !== "history") {
      pushUrlWithoutNextNavigation(historyLocationUrl(selectedSession.id));
    }
  }, [selectedSession]);

  const closeFullHistory = useCallback(() => {
    setHistoryDialogOpen(false);
    setHistoryLocation({ open: false, leafId: null, entryId: null });
    const params = new URLSearchParams(window.location.search);
    params.delete("view"); params.delete("historyLeaf"); params.delete("historyEntry");
    pushUrlWithoutNextNavigation(`?${params}`);
    requestAnimationFrame(() => {
      const target = historyReturnFocus.current;
      if (target?.isConnected) target.focus({ preventScroll: true }); else chatInputRef.current?.focus();
    });
  }, []);
  const navigateHistory = useCallback((leafId: string | null, entryId: string | null) => {
    const id = selectedSessionIdRef.current;
    if (!id) return;
    setHistoryLocation({ open: true, leafId, entryId });
    const url = historyLocationUrl(id, leafId, entryId);
    if (window.location.search !== url) pushUrlWithoutNextNavigation(url);
  }, []);
  const openRelatedHistory = useCallback(async (id: string) => {
    const version = ++workspaceNavigationVersionRef.current;
    const session = await resolveNavigationSession(id);
    if (version !== workspaceNavigationVersionRef.current) return;
    if (!session) throw new Error(`Session ${id} is no longer available.`);
    if (!await handleSelectSession(session, true) || selectedSessionIdRef.current !== id) return;
    setHistoryLocation({ open: true, leafId: null, entryId: null }); setHistoryDialogOpen(true);
    pushUrlWithoutNextNavigation(historyLocationUrl(id));
  }, [handleSelectSession, resolveNavigationSession]);

  const handleTaskRename = useCallback(async (name: string) => {
    if (!selectedSession) return;
    const response = await fetch(`/api/sessions/${encodeURIComponent(selectedSession.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) return;
    setSelectedSession((current) => current?.id === selectedSession.id ? { ...current, name } : current);
    setRefreshKey((key) => key + 1);
  }, [selectedSession]);

  const handleTaskExport = useCallback(() => {
    handleViewFullHistory();
  }, [handleViewFullHistory]);

  const handleOpenTaskChanges = useCallback(() => {
    if (rightPanelOverlayMode) setSidebarOpen(false);
    setRightPanelTab("review");
    setRightPanelOpen(true);
  }, [rightPanelOverlayMode, setRightPanelOpen, setRightPanelTab]);

  const runFileSessionId = selectedRoom ? roomPanelMember?.binding.sessionId ?? null : selectedSession?.id ?? null;
  const runFileSessionRunning = runningTaskSnapshots.some(snapshot => snapshot.id === runFileSessionId
    && (snapshot.runtime === "running" || snapshot.runtime === "stopping"));
  const { snapshot: runFileChanges, reportStart: reportRunFileStart, refresh: refreshRunFileChanges } = useRunFileChanges(
    runFileSessionId, !settingsDialogOpen && (!selectedRoom || rightPanelOpen && rightPanelTab === "files"),
    runFileSessionRunning, explorerRefreshKey,
  );
  const runFilesOpen = !shownSubagent && rightPanelOpen && rightPanelTab === "files" && fileNavMode === "run";
  const toggleRunFiles = useCallback(() => {
    if (runFilesOpen) { setRightPanelOpen(false); return; }
    if (rightPanelOverlayMode) setSidebarOpen(false);
    setSubagentSelection(undefined);
    setFileNavMode("run");
    setFilePaneLayout("split");
    setRightPanelTab("files");
    setRightPanelOpen(true);
  }, [rightPanelOverlayMode, runFilesOpen, setRightPanelOpen, setRightPanelTab]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const effectiveNewSessionCwd = newSessionCwd;
  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null;
  const showRoom = selectedRoom !== null;
  const showConversation = showChat || showRoom;
  const isProjectlessSurface = isProjectlessConversation || isProjectlessChatCwd(selectedRoom?.projectRoot) || (
    !selectedRoom
    && !selectedSession
    && effectiveNewSessionCwd === null
    && initialNavigation.requestedCwd === null
  );
  const projectCwd = selectedRoom?.projectRoot ?? selectedSession?.cwd ?? effectiveNewSessionCwd;
  const currentProjectCwd = isProjectlessSurface
    ? null
    : selectedRoom?.projectRoot ?? selectedSession?.cwd ?? effectiveNewSessionCwd ?? activeCwd;
  const currentProjectPath = isProjectlessSurface
    ? null
    : selectedRoom?.projectRoot ?? selectedSession?.projectRoot ?? activeProjectRootRef.current ?? currentProjectCwd;
  const currentProjectName = isProjectlessSurface
    ? translate("sidebar.chats")
    : currentProjectPath ? getFileName(currentProjectPath) || currentProjectPath : null;
  const requestCompanionInteraction = useCallback(async () => {
    const model = companionPreferences.interactionModel;
    if (!model) throw new Error("companion_model_required");
    const context = buildCompanionInteractionContext({
      rhythm: companionWorkRhythm,
      session: {
        cwd: projectCwd ?? activeCwd ?? undefined,
        sessionId: selectedSession?.id,
        sessionTitle: selectedSession?.name || selectedSession?.firstMessage,
        status: companionActivity.status,
        stats: sessionStats,
        contextUsage,
      },
      runningTasks: runningTaskSnapshots,
      personalTasks: companionPreferences.todos,
      includeWorkContext: companionPreferences.shareWorkContext,
    });
    return requestCompanionSpeech({
      model,
      cwd: projectCwd ?? activeCwd ?? undefined,
      locale,
      context,
    });
  }, [activeCwd, companionActivity.status, companionPreferences.interactionModel, companionPreferences.shareWorkContext, companionPreferences.todos, companionWorkRhythm, contextUsage, locale, projectCwd, runningTaskSnapshots, selectedSession, sessionStats]);
  const [topbarGitStatus, setTopbarGitStatus] = useState<GitStatusResponse | null>(null);
  useEffect(() => {
    setTopbarGitStatus(null);
    setCurrentIsGitRepository(false);
  }, [currentProjectCwd, selectedRoom]);
  const gitPollCwdRef = useRef<string | null>(null);
  const gitPollRefreshRef = useRef(explorerRefreshKey);
  const gitPrevBusyRef = useRef(false);
  useEffect(() => {
    if (!currentProjectCwd || selectedRoom) {
      gitPollCwdRef.current = null;
      gitPrevBusyRef.current = false;
      setTopbarGitStatus(null);
      setCurrentIsGitRepository(false);
      return;
    }
    const isTaskBusy = Boolean(taskControls?.disabled);
    const cwdOrRefreshChanged = gitPollCwdRef.current !== currentProjectCwd || gitPollRefreshRef.current !== explorerRefreshKey;
    const justFinishedTask = gitPrevBusyRef.current && !isTaskBusy;
    gitPollCwdRef.current = currentProjectCwd;
    gitPollRefreshRef.current = explorerRefreshKey;
    gitPrevBusyRef.current = isTaskBusy;

    let disposed = false;
    let consecutiveGitFailures = 0;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    const load = async () => {
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      const requestController = new AbortController();
      controller = requestController;
      try {
        const status = await requestGitStatus(currentProjectCwd, { signal: requestController.signal, summary: true });
        consecutiveGitFailures = 0;
        if (!disposed) {
          setTopbarGitStatus((previous) => previous && previous.branch === status.branch && previous.repositoryRoot === status.repositoryRoot && previous.additions === status.additions && previous.deletions === status.deletions && previous.isGitRepository === status.isGitRepository ? previous : status);
          setCurrentIsGitRepository(status.isGitRepository);
        }
      } catch {
        if (!requestController.signal.aborted) consecutiveGitFailures += 1;
      }
      // Recover the entry after a transient startup failure, including idle chats.
      const retryStartup = consecutiveGitFailures > 0 && consecutiveGitFailures <= 2;
      if (!disposed && !requestController.signal.aborted && (isTaskBusy || retryStartup) && document.visibilityState === "visible") {
        timer = window.setTimeout(() => { void load(); }, 5_000);
      }
    };
    const refresh = () => { if (!disposed) void load(); };
    if (cwdOrRefreshChanged || justFinishedTask) {
      void load();
    } else if (isTaskBusy && document.visibilityState === "visible") {
      timer = window.setTimeout(() => { void load(); }, 5_000);
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
      else { controller?.abort(); if (timer !== undefined) window.clearTimeout(timer); }
    };
    window.addEventListener("piora:git-status-changed", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      controller?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("piora:git-status-changed", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [currentProjectCwd, selectedRoom, taskControls?.disabled, explorerRefreshKey]);
  const [commitRequest, setCommitRequest] = useState<{ cwd: string; id: number } | null>(null);
  useEffect(() => {
    if (!rightPanelOpen || rightPanelTab !== "review" || commitRequest?.cwd !== workspaceCwd) setCommitRequest(null);
  }, [commitRequest, rightPanelOpen, rightPanelTab, workspaceCwd]);
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showConversation;
  const onboardingProjectPath = onboardingProjectCwd ?? currentProjectCwd;

  const handleOnboardingChooseProject = useCallback(() => {
    if (showPlaceholder) {
      if (rightPanelOverlayMode || isMobile || rightPanelMaximized) setRightPanelOpen(false);
      setOnboardingProjectPickerRequestKey((key) => key + 1);
      return;
    }
    handleOpenProjectPicker();
  }, [handleOpenProjectPicker, showPlaceholder, rightPanelOverlayMode, isMobile, rightPanelMaximized, setRightPanelOpen]);

  const handlePrepareFirstPrompt = useCallback((prompt: string) => {
    chatInputRef.current?.insertIfEmpty(prompt);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }, []);

  const handleNewSessionInCurrentProject = useCallback(() => {
    if (!currentProjectCwd) return;
    handleRequestNewSession({ cwd: currentProjectCwd, root: currentProjectPath ?? currentProjectCwd });
  }, [currentProjectCwd, currentProjectPath, handleRequestNewSession]);


  useEffect(() => {
    const cycleWorkspaceFocus = (event: KeyboardEvent) => {
      if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey || settingsDialogOpen) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const targets: Array<{ zone: "sidebar" | "composer" | "panel"; focus: () => void }> = [];
      if (sidebarOpen) targets.push({ zone: "sidebar", focus: () => sessionSidebarRef.current?.focusPrimaryNavigation() });
      targets.push({ zone: "composer", focus: () => chatInputRef.current?.focus() });
      if (rightPanelOpen) targets.push({ zone: "panel", focus: () => rightPanelRef.current?.focusActiveTab() });
      if (targets.length < 2) return;

      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const currentZone = activeElement?.closest(".session-sidebar-content")
        ? "sidebar"
        : activeElement?.closest("#file-panel")
          ? "panel"
          : "composer";
      const currentIndex = Math.max(0, targets.findIndex((target) => target.zone === currentZone));
      const delta = event.shiftKey ? -1 : 1;
      const nextIndex = (currentIndex + delta + targets.length) % targets.length;
      event.preventDefault();
      targets[nextIndex].focus();
    };
    window.addEventListener("keydown", cycleWorkspaceFocus);
    return () => window.removeEventListener("keydown", cycleWorkspaceFocus);
  }, [rightPanelOpen, settingsDialogOpen, sidebarOpen]);

  useEffect(() => {
    const onOpenAgentBrowser = (event: Event) => {
      const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (!sessionId || sessionId !== rightPanelSessionId) return;
      setRightPanelTab("browser");
      setRightPanelOpen(true);
      requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab());
    };
    const onOpenWorkflowPanel = (event: Event) => {
      const detail = (event as CustomEvent<OpenWorkflowPanelDetail>).detail;
      if (!isWorkflowSidePanelTab(detail?.tab) || (detail.sessionId && detail.sessionId !== rightPanelSessionId)) return;
      setRightPanelTab(detail.tab);
      setRightPanelOpen(true);
      requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab());
    };
    window.addEventListener("piora:open-agent-browser", onOpenAgentBrowser);
    window.addEventListener(OPEN_WORKFLOW_PANEL_EVENT, onOpenWorkflowPanel);
    return () => {
      window.removeEventListener("piora:open-agent-browser", onOpenAgentBrowser);
      window.removeEventListener(OPEN_WORKFLOW_PANEL_EVENT, onOpenWorkflowPanel);
    };
  }, [rightPanelSessionId, setRightPanelOpen, setRightPanelTab]);

  const sideChatSettings = useSideChatSettings();
  const sideChatEnabled = sideChatSettings.enabled && !selectedRoom;
  const visibleRightPanelTab = !sideChatSettings.ready && isSideChatTab(rightPanelTab) ? "home" : rightPanelTab;
  const sideChatButtonRef = useRef<HTMLButtonElement | null>(null);
  const [sideChatSwitcherOpen, setSideChatSwitcherOpen] = useState(false);
  const parentSideChatSnapshot = useMemo(
    () => (selectedSession && !selectedRoom ? runningTaskSnapshots.find((item) => item.id === selectedSession.id) ?? null : null),
    [runningTaskSnapshots, selectedRoom, selectedSession],
  );
  const handleJumpToMainChat = useCallback(() => {
    setRightPanelMaximized(false);
    if (isMobile) setRightPanelOpen(false);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [isMobile, setRightPanelMaximized, setRightPanelOpen]);
  const handlePromotedSideChat = useCallback((promotedSession: SessionInfo) => {
    setRefreshKey((key) => key + 1);
    void handleSelectSession(promotedSession);
  }, [handleSelectSession]);
  const sideChat = useSideChatController({
    enabled: sideChatEnabled,
    parentSession: selectedRoom ? null : selectedSession,
    parentSnapshot: parentSideChatSnapshot,
    parentRunning: Boolean(taskControls?.disabled),
    rightPanelOpen: rightPanelOpen && !subagentSelection && !settingsDialogOpen,
    rightPanelTab: visibleRightPanelTab,
    setRightPanelOpen,
    setRightPanelTab,
    restoredSideChatTab: sideChatSettings.ready ? restoredSideChatTab : null,
    onRestoredSideChatTabHandled: clearLegacySideChatTab,
    onPromotedSession: handlePromotedSideChat,
    onJumpToParent: handleJumpToMainChat,
    onOpenFile: handleOpenLinkedFile,
  });
  const selectActivitySession = useActivityNavigation({
    sessionId: selectedSession?.id, navigationVersion: workspaceNavigationVersionRef, selectSession: handleSelectSession,
    compact: isMobile, closeSidebar: setSidebarOpen, sideChats: sideChat.items, selectSideChat: sideChat.selectSideChat,
  });
  useEffect(() => {
    setSideChatSwitcherOpen(false);
  }, [selectedSession?.id, sideChatEnabled]);

  const commandActions = useMemo<CommandContext["actions"]>(() => ({
    "navigate.newSession": handleNewSessionInCurrentProject,
    "navigate.chooseProject": handleOpenProjectPicker,
    "navigate.searchFiles": () => { setRightPanelTab("files"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusFileSearch()); },
    "navigate.searchChats": () => sessionSidebarRef.current?.openConversationSearch(),
    "navigate.activity": handleToggleActivity,
    "navigate.focusComposer": () => chatInputRef.current?.focus(),
    "navigate.history": handleViewFullHistory,
    "session.rename": (argument) => argument?.trim() ? void handleTaskRename(argument.trim()) : chatInputRef.current?.insertText("/name "),
    "session.export": handleTaskExport,
    "session.compact": () => chatInputRef.current?.insertText("/compact"),
    "session.stats": () => chatInputRef.current?.insertText("/session"),
    "model.select": () => openSettings("models"),
    "model.thinking": () => openSettings("models"),
    "panel.review": () => { setRightPanelTab("review"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab()); },
    "panel.files": () => { setRightPanelTab("files"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab()); },
    "panel.commands": () => { setRightPanelTab("commands"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab()); },
    "panel.browser": () => { setRightPanelTab("browser"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab()); },
    "panel.design": () => { setRightPanelTab("design"); setRightPanelOpen(true); requestAnimationFrame(() => rightPanelRef.current?.focusActiveTab()); },
    "panel.openSideChat": () => {
      if (!sideChat.canCreate) return;
      void sideChat.openOrCreateSideChat().then(() => dispatchFocusSideChatComposer());
    },
    "composer.focusSideChat": () => {
      const targetId = sideChat.activeSideChatId ?? sideChat.openIds[0];
      if (!targetId) return;
      sideChat.selectSideChat(targetId);
      dispatchFocusSideChatComposer(targetId);
    },
    "composer.focusMainChat": () => { chatInputRef.current?.focus(); },
    "composer.voiceInput": () => { chatInputRef.current?.focus(); chatInputRef.current?.toggleVoiceInput(); },
    "composer.togglePlanMode": () => { chatInputRef.current?.focus(); chatInputRef.current?.togglePlanMode(); },
    "companion.togglePanel": () => { void window.piDesktop?.companionAction?.("open-panel"); },
    "companion.clipboard": () => { void window.piDesktop?.clipboard?.historyV2?.open("quick"); },
    "panel.toggleSidebar": () => setSidebarOpen((open) => !open),
    "panel.close": () => setRightPanelOpen(false),
    "settings.general": () => openSettings("general"),
    "git.commit": (argument) => {
      setRightPanelTab("review");
      setRightPanelOpen(true);
      window.setTimeout(() => {
        if (argument?.trim()) window.dispatchEvent(new CustomEvent("piora:prefill-commit-message", { detail: { cwd: currentProjectCwd, message: argument.trim() } }));
        else window.dispatchEvent(new CustomEvent("piora:focus-review-commit"));
      }, 0);
    },
    "git.refresh": handleExplorerRefresh,
  }), [currentProjectCwd, handleExplorerRefresh, handleNewSessionInCurrentProject, handleOpenProjectPicker, handleTaskExport, handleTaskRename, handleToggleActivity, handleViewFullHistory, openSettings, setRightPanelOpen, setRightPanelTab, sideChat]);
  const commandContext = useMemo<CommandContext>(() => ({
    hasProject: Boolean(currentProjectCwd),
    hasSession: Boolean(selectedSession),
    isRunning: Boolean(taskControls?.disabled),
    isGitRepository: currentIsGitRepository,
    sideChatEnabled,
    hasSideChat: sideChat.openIds.length > 0,
    actions: commandActions,
  }), [commandActions, currentIsGitRepository, currentProjectCwd, selectedSession, sideChat.openIds.length, sideChatEnabled, taskControls?.disabled]);
  const shortcutLabels = useMemo(() => Object.fromEntries(APPLICATION_SHORTCUTS.map((item) => [
    item.id,
    formatShortcutBinding(shortcutBindings[item.id], isMacPlatform(typeof window === "undefined" ? undefined : window.piDesktop?.platform)),
  ])), [shortcutBindings]);
  const { commands: guiCommands, run: runGuiCommand } = useCommands(commandContext, translate, shortcutLabels);

  useEffect(() => {
    const handleApplicationShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const shortcut = APPLICATION_SHORTCUTS.find((item) => shortcutMatchesEvent(
        event,
        shortcutBindings[item.id],
        isMacPlatform(window.piDesktop?.platform),
      ));
      if (!shortcut) return;
      // The composer owns this shortcut so it remains available while its
      // textarea is focused and ignores editors, terminals, and other inputs.
      if (shortcut.id === "composer.voiceInput" || shortcut.id === "composer.togglePlanMode") return;
      // Device capture belongs to the visible Harmony panel, never a global command.
      if (shortcut.id === "harmony.screenshot") return;
      const insideComposer = Boolean((event.target instanceof Element ? event.target : null)?.closest(".chat-composer-surface"));
      if (shortcut.id === "navigate.activity" && (event.repeat || event.isComposing || event.getModifierState("AltGraph"))) return;
      const allowInsideComposer = shortcut.id === "panel.openSideChat" || shortcut.id === "composer.focusMainChat" || shortcut.id === "navigate.activity";
      if (shouldPreserveApplicationShortcut(event.target) && !(allowInsideComposer && insideComposer)) return;
      if (historyDialogOpen && shortcut.id.startsWith("session.")) return;
      event.preventDefault();
      if (shortcut.id === "palette.open") setCommandPaletteOpen(true);
      else void commandActions[shortcut.id]?.();
    };
    window.addEventListener("keydown", handleApplicationShortcut);
    return () => window.removeEventListener("keydown", handleApplicationShortcut);
  }, [commandActions, historyDialogOpen, shortcutBindings]);

  useEffect(() => {
    const apply = window.piDesktop?.setKeyboardShortcuts;
    if (!apply) return;
    const revision = ++shortcutApplyRevisionRef.current;
    shortcutApplyQueueRef.current = shortcutApplyQueueRef.current.then(async () => {
      let accepted = false;
      try { accepted = await apply(shortcutBindings); } catch { /* The renderer keeps the last accepted settings. */ }
      if (accepted) acceptedShortcutBindingsRef.current = shortcutBindings;
      if (revision !== shortcutApplyRevisionRef.current || accepted) return;
      const previous = acceptedShortcutBindingsRef.current;
      if (previous) {
        const overrides = Object.fromEntries(APPLICATION_SHORTCUTS
          .filter((item) => previous[item.id] !== item.defaultBinding)
          .map((item) => [item.id, previous[item.id]]));
        window.localStorage.setItem(KEYBOARD_SHORTCUT_STORAGE_KEY, serializeShortcutOverrides(overrides));
        window.dispatchEvent(new Event("piora:keyboard-shortcuts-changed"));
      }
      window.dispatchEvent(new Event("piora:keyboard-shortcut-registration-error"));
    }).catch(() => { window.dispatchEvent(new Event("piora:keyboard-shortcut-registration-error")); });
  }, [shortcutBindings]);

  useEffect(() => {
    if (!window.piDesktop?.setNetworkProxy) return;
    const controller = new AbortController();
    void fetch("/api/network-proxy", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((settings: { mode: "system" | "manual" | "direct"; proxyUrl: string; bypass: string } | null) => (
        settings ? window.piDesktop?.setNetworkProxy?.(settings) : undefined
      ))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  const piPaletteCommands = useMemo<Command[]>(() => piSlashCommands.map((item) => ({
    id: `pi:${item.source}:${item.name}`,
    group: "session",
    title: `/${item.name}${item.description ? ` — ${item.description}` : ""}`,
    source: item.sourceInfo?.source ?? item.source,
    enabled: () => selectedSession ? true : { reason: "commands.needsSession" },
    run: () => { chatInputRef.current?.insertText(`/${item.name} `); chatInputRef.current?.focus(); },
  })), [piSlashCommands, selectedSession]);
  const paletteCommands = useMemo(() => [...guiCommands, ...piPaletteCommands], [guiCommands, piPaletteCommands]);
  const searchPaletteCommands = useCallback((query: string) => filterGuiCommands(paletteCommands, query, (item) => item.id.startsWith("pi:") ? item.title : translate(item.title)), [paletteCommands, translate]);
  const runPaletteCommand = useCallback(async (item: Command, argument?: string) => { if (item.id.startsWith("pi:")) await item.run(commandContext, argument); else await runGuiCommand(item, argument); }, [commandContext, runGuiCommand]);

  const handleCopyCurrentProjectPath = useCallback(() => {
    if (!currentProjectCwd) return;
    void copyText(currentProjectCwd).then(() => {
      if (projectPathCopyTimerRef.current) clearTimeout(projectPathCopyTimerRef.current);
      setProjectPathCopied(true);
      projectPathCopyTimerRef.current = setTimeout(() => setProjectPathCopied(false), 1400);
    }).catch(() => {});
  }, [currentProjectCwd]);

  const settingsProjectCwd = projectCwd ?? activeCwd;
  const chooseSettingsProject = (title: string) => <SettingsProjectEmpty title={title} onChoose={() => {
    setSettingsDialogOpen(false);
    handleOpenProjectPicker();
  }} />;
  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const baseWindowTitle = activeCwdName ? `${activeCwdName} - ${APP_DISPLAY_NAME}` : brandText("Piora");
  const hasPendingInput = runningTaskSnapshots.some((snapshot) => snapshot.pendingApproval);
  const windowTitle = hasPendingInput
    ? `${baseWindowTitle}${translate("app.titlePendingInput")}`
    : baseWindowTitle;
  const desktopUpdateAvailable = desktopUpdateState?.status === "available"
    || desktopUpdateState?.status === "downloading"
    || desktopUpdateState?.status === "downloaded";
  const desktopMenus: Array<{ id: DesktopMenuId; label: string }> = locale === "zh-CN"
    ? [
        { id: "file", label: "文件" },
        { id: "edit", label: "编辑" },
        { id: "view", label: "视图" },
        { id: "help", label: "帮助" },
      ]
    : [
        { id: "file", label: "File" },
        { id: "edit", label: "Edit" },
        { id: "view", label: "View" },
        { id: "help", label: "Help" },
      ];

  useEffect(() => {
    const syncWindowTitle = () => {
      if (document.title !== windowTitle) document.title = windowTitle;
    };

    syncWindowTitle();
    const observer = new MutationObserver(syncWindowTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [windowTitle]);

  const effectiveRightPanelMaximized = rightPanelMaximized && !shownSubagent;
  const sidebarContent = (
    <SessionSidebar
      ref={sessionSidebarRef}
      selectedSession={selectedSession}
      selectedSessionId={selectedSession?.id ?? null}
      selectedSubagent={subagentSelection}
      onOpenSubagent={openSidebarSubagent}
      selectedRoomId={selectedRoom?.id ?? null}
      onSelectSession={handleSelectSession}
      onSelectActivitySession={selectActivitySession}
      activityShortcut={formatShortcutBinding(shortcutBindings["navigate.activity"], isMacPlatform(typeof window === "undefined" ? undefined : window.piDesktop?.platform))}
      sidebarVisible={sidebarOpen && !effectiveRightPanelMaximized && !(shownSubagent && (rightPanelOverlayMode || isMobile))}
      onSelectSearchResult={handleSelectSearchResult}
      onOpenSearchFile={handleOpenFile}
      onSelectRoom={handleSelectRoom}
      onNewSession={handleNewSession}
      onRequestNewSession={handleRequestNewSession}
      initialSessionId={initialSessionId}
      initialRoomId={initialRoomId}
      skipInitialProjectSelection={initialNavigation.requestedCwd !== null}
      onInitialRestoreDone={handleInitialRestoreDone}
      onInitialRoomRestoreDone={handleInitialRestoreDone}
      refreshKey={refreshKey}
      onSessionDeleted={handleSessionDeleted}
      selectedCwd={isProjectlessSurface ? null : selectedRoom?.projectRoot ?? selectedSession?.cwd ?? newSessionCwd ?? null}
      activeProjectRoot={currentProjectPath}
      onCwdChange={handleCwdChange}
      onOpenSettings={openSettings}
    />
  );

  const settingsPage = settingsDialogOpen ? (
    <SettingsDialog
      open={settingsDialogOpen}
      onClose={() => { setSettingsDialogOpen(false); setSettingsItemId(undefined); }}
      activeKey={settingsKey}
      focusedItemId={settingsItemId}
      onActiveKeyChange={(key, itemId) => { setMcpToolsFocus(null); setSettingsKey(key); setSettingsItemId(itemId); }}
      onOpenOnboarding={() => {
        setSettingsDialogOpen(false);
        setOnboardingRestartKey((key) => key + 1);
      }}
      modelCwd={projectCwd ?? activeCwd ?? undefined}
      sections={{
        desktopExtensions: <DesktopExtensionsSettings />,
        shell: <SmartShellSettings />,
        tools: (currentProjectPath ?? settingsProjectCwd) ? (
          <ProjectToolsConfig cwd={(currentProjectPath ?? settingsProjectCwd)!} onChanged={setSessionCapabilities} mcpFocus={mcpToolsFocus} onClearMcpFocus={() => setMcpToolsFocus(null)} />
        ) : chooseSettingsProject(translate("projectTools.title")),
        automations: (
          <AutomationPanel
            embedded
            sessionId={selectedSession?.id ?? null}
            sessionName={selectedSession?.name}
            cwd={projectCwd ?? activeCwd}
            onAutomationChanged={() => setSessionKey((key) => key + 1)}
          />
        ),
        shortcuts: <ShortcutSettings globalShortcutEnabled={globalShortcutEnabled} onGlobalShortcutToggle={desktopChrome ? toggleGlobalShortcut : undefined} />,
        extensions: settingsProjectCwd ? (
          <ExtensionsConfig
            cwd={settingsProjectCwd!}
            sessionId={selectedSession?.id ?? null}
            onReloaded={() => setSessionKey((key) => key + 1)}
          />
        ) : chooseSettingsProject(translate("settings.extensions")),
        models: (
          <ModelsConfig
            embedded
            cwd={projectCwd ?? activeCwd ?? undefined}
            focusTarget={modelsFocus}
            focusedItemId={settingsKey === "modelRuntime" ? (settingsItemId ?? "modelRuntime") : settingsItemId}
            onClearFocusTarget={() => setModelsFocus(null)}
            onModelsChanged={() => { clearModelCatalogCache(); setModelsRefreshKey((key) => key + 1); }}
            onClose={() => setSettingsKey("models")}
          />
        ),
        skills: settingsProjectCwd ? (
          <SkillsConfig
            embedded
            cwd={settingsProjectCwd!}
            sessionId={selectedSession?.id ?? null}
            onReloaded={() => setSessionKey((key) => key + 1)}
            onClose={() => setSettingsKey("skills")}
          />
        ) : chooseSettingsProject(translate("common.skills")),
        plugins: settingsProjectCwd ? (
          <PluginsConfig
            embedded
            cwd={settingsProjectCwd!}
            sessionId={selectedSession?.id ?? null}
            onClose={() => setSettingsKey("extensions")}
            onOpenProjectTools={(server) => { setMcpToolsFocus(server); setSettingsKey("tools"); }}
            onReloaded={() => setSessionKey((key) => key + 1)}
          />
        ) : chooseSettingsProject(translate("common.plugins")),
        appearance: <AppearanceSettings />,
        speech: (
          <SpeechSettings />
        ),
        usage: (
          <UsageStatsPanel />
        ),
        archived: (
          <ChatStorageSettingsPage
            initialTab={settingsKey === "trash" || settingsItemId === "trash" ? "trash" : "archived"}
            onChanged={() => setRefreshKey((key) => key + 1)}
            onSessionDeleted={handleSessionDeleted}
          />
        ),
        companion: (
          <CompanionSettingsDialog
            embedded
            open
            onClose={() => setSettingsKey("companion")}
            companionOpen={companionOpen}
            onCompanionOpenChange={setCompanionOpen}
            alwaysOnTop={companionAlwaysOnTop}
            onAlwaysOnTopChange={(alwaysOnTop) => {
              setCompanionPreferences((current) => ({ ...current, alwaysOnTop }));
            }}
            idleTricks={companionPreferences.idleTricks !== false}
            onIdleTricksChange={(idleTricks) => {
              setCompanionPreferences((current) => ({ ...current, idleTricks }));
            }}
            desktopMode={desktopChrome}
            preferences={companionPreferences}
            setPreferences={setCompanionPreferences}
            cwd={projectCwd ?? activeCwd ?? undefined}
            canSendPhrase={canSendCompanionPhrase(companionActivity.status, showChat)}
            onSendPhrase={handleSendCompanionPhrase}
            selectedPetId={companionPreferences.selectedPetId}
            onSelectPet={handleSelectCompanionPet}
            catalog={companionPets.catalog}
            loading={companionPets.loading}
            error={companionPets.error}
            importingPetKey={companionPets.importingPetKey}
            importingArchive={companionPets.importingArchive}
            onRefresh={() => { void companionPets.loadPets(); }}
            onImportPet={companionPets.importPet}
            onImportArchive={companionPets.importPetArchive}
          />
        ),
      }}
      conversation={{
        sessionId: selectedRoom ? undefined : selectedSession?.id,
        systemPrompt,
        onSystemPromptSaved: handleSystemPromptSaved,
        notificationEnabled,
        notificationCapability,
        onNotificationToggle: () => { void onNotificationToggle(); },
      }}
      desktop={{
        available: desktopChrome,
      }}
    />
  ) : null;
  const rightPanelIsResizing = subagentPanelOpen ? subagentPanelResizer.isResizing : rightPanelResizer.isResizing;
  const openInlineHtmlPreviewIds = useMemo(() => new Set(
    fileTabs.filter((tab) => tab.kind === "inline-html").map((tab) => tab.id),
  ), [fileTabs]);
  const activeInlineHtmlPreviewId = rightPanelOpen && !shownSubagent && !settingsDialogOpen
    && visibleRightPanelTab === "files" && fileNavMode === "tree" && filePaneLayout !== "tree"
    && activeFileTabId && openInlineHtmlPreviewIds.has(activeFileTabId) ? activeFileTabId : null;

  return (
    <AnswerLinkProvider openLink={answerNavigation.openLink}>
    <HtmlPreviewProvider
      openHtmlPreview={handleOpenInlineHtmlPreview}
      syncHtmlPreview={handleSyncInlineHtmlPreview}
      openPreviewIds={openInlineHtmlPreviewIds}
      activePreviewId={activeInlineHtmlPreviewId}
    >
    <style>{`
      @keyframes session-info-pop {
        0% {
          opacity: 0;
          transform: translateY(-24px);
          filter: blur(6px);
          box-shadow: 0 2px 8px rgba(0,0,0,0);
        }
        55% {
          opacity: 1;
          transform: translateY(0);
          filter: blur(0);
          background: color-mix(in srgb, var(--accent) 8%, var(--bg-panel));
          box-shadow: 0 18px 44px rgba(37,99,235,0.16);
        }
        100% {
          opacity: 1;
          transform: translateY(0);
          filter: blur(0);
          background: var(--bg-panel);
          box-shadow: 0 10px 28px rgba(0,0,0,0.10);
        }
      }
      @keyframes session-info-light-wash {
        0% {
          opacity: 0;
          transform: translateX(-110%) skewX(-16deg);
        }
        24% {
          opacity: 0.42;
        }
        100% {
          opacity: 0;
          transform: translateX(115%) skewX(-16deg);
        }
      }
      .session-info-popover {
        position: relative;
        overflow: hidden;
        transform-origin: top right;
        animation: session-info-pop 360ms ease-out both;
        will-change: transform, opacity, filter, background, box-shadow;
      }
      .session-info-popover::after {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 44%;
        pointer-events: none;
        background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 24%, transparent), transparent);
        animation: session-info-light-wash 620ms ease-out both;
      }
      @media (prefers-reduced-motion: reduce) {
        .session-info-popover,
        .session-info-popover::after {
          animation: none;
        }
      }
      @media (max-width: 640px) {
        .sidebar-overlay-backdrop.sidebar-mobile-pending {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        .sidebar-container.sidebar-mobile-pending.sidebar-open {
          transform: translateX(-100%);
          box-shadow: none;
        }
      }
    `}</style>
    <div
      className={`app-shell${desktopChrome ? " desktop-chrome" : ""}`}
      data-app-hydrated={appHydrated ? "" : undefined}
      data-side-panel-mode={rightPanelOverlayMode ? "overlay" : "split"}
      style={{
        "--workspace-min-width": `${effectiveRightPanelOpen && !rightPanelOverlayMode ? CHAT_MIN_WIDTH_WITH_RIGHT_PANEL : WORKSPACE_MIN_WIDTH}px`,
        "--right-panel-width": `${rightPanelResizer.width}px`,
        display: "flex",
        height: "100dvh",
        overflow: "hidden",
        background: "var(--bg)",
      } as React.CSSProperties}
    >
      <a className="skip-to-content" href="#piora-main-content">{translate("a11y.skipToContent")}</a>
      {desktopChrome ? (
        <header className="desktop-titlebar" aria-label={windowTitle}>
          <button
            type="button"
            className="desktop-titlebar-sidebar-toggle"
            onClick={handleSidebarToggle}
            title={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
            aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
            aria-expanded={sidebarOpen}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="1" />
              <path d="M9 3v18" />
            </svg>
          </button>
          <nav className="desktop-titlebar-menus" aria-label={locale === "zh-CN" ? "应用菜单" : "Application menu"}>
            {desktopMenus.map((menu) => (
              <button
                key={menu.id}
                type="button"
                className="desktop-titlebar-menu"
                aria-haspopup="menu"
                aria-expanded={openDesktopMenuId === menu.id}
                data-active={openDesktopMenuId === menu.id ? "true" : "false"}
                onClick={(event) => { void openDesktopMenu(menu.id, event.currentTarget); }}
              >
                <span>{menu.label}</span>
              </button>
            ))}
            {desktopUpdateState?.audience === "preview" ? (
              <span
                className="desktop-titlebar-preview-badge"
                title={locale === "zh-CN" ? "此设备接收正式版和内测版更新" : "This device receives stable and preview updates"}
              >
                {locale === "zh-CN" ? "内测版" : "Preview"}
              </span>
            ) : null}
            {desktopUpdateAvailable ? (
              <button
                type="button"
                className="desktop-titlebar-update-button"
                data-status={desktopUpdateState?.status}
                onClick={handleOpenDesktopUpdate}
                aria-label={locale === "zh-CN" ? brandText("下载 Piora 更新") : brandText("Download Piora update")}
                title={locale === "zh-CN" ? brandText("Piora 有可用更新") : brandText("A Piora update is available")}
              >
                <AliIcon name="download" size={15} />
                <span className="desktop-titlebar-update-dot" aria-hidden="true" />
              </button>
            ) : null}
          </nav>
          <div className="desktop-titlebar-drag" />
          <ComputerActivityStrip selectedId={selectedSession?.id} onOpen={openNotificationSession} />
        </header>
      ) : null}
      {/* Mobile overlay backdrop */}
      <div
        className={`sidebar-overlay-backdrop${mobileSidebarReady ? "" : " sidebar-mobile-pending"}`}
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        ref={sidebarResizer.panelRef}
        id="session-sidebar"
        inert={!sidebarOpen || effectiveRightPanelMaximized || Boolean(shownSubagent && (rightPanelOverlayMode || isMobile))}
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizer.isResizing ? " sidebar-resizing" : ""}`}
        style={{
          "--sidebar-width": `${sidebarResizer.width}px`,
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          display: effectiveRightPanelMaximized ? "none" : "flex",
          flexDirection: "column",
          flexShrink: 0,
          zIndex: 200,
        } as React.CSSProperties}
      >
        {sidebarContent}
      </div>
      {sidebarOpen && !effectiveRightPanelMaximized && (
        <div
          {...sidebarResizer.separatorProps}
          aria-controls="session-sidebar"
          className={`panel-resize-handle sidebar-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar"
          title={`${translate("layout.resizeSidebar")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Center: chat */}
      <div id="piora-main-content" role="main" tabIndex={-1} className="workspace-main" inert={Boolean(shownSubagent && (rightPanelOverlayMode || isMobile))} style={{ flex: 1, display: effectiveRightPanelMaximized ? "none" : "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>
        {/* Quiet conversation chrome: identity on the left, contextual actions on the right. */}
        <div ref={topBarRef} className="app-topbar">
          <button
            className="topbar-control topbar-icon-button topbar-sidebar-toggle"
            onClick={handleSidebarToggle}
            title={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
            aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
          >
            {sidebarOpen ? (
              <AliIcon name="layout" size={16} />
            ) : (
              <AliIcon name="menu" size={18} />
            )}
           </button>
          <div className="app-topbar-identity" aria-live="polite">
            <button
              ref={projectBtnRef}
              className="app-topbar-title"
              type="button"
              onClick={() => toggleTopPanel("project")}
              onMouseEnter={openProjectPanelOnHover}
              onMouseLeave={closeProjectPanelAfterHover}
              title={currentProjectPath ?? translate("projectMenu.noProject")}
              aria-label={translate("projectMenu.title")}
              aria-haspopup="menu"
              aria-expanded={activeTopPanel === "project"}
              aria-pressed={activeTopPanel === "project"}
              data-active={activeTopPanel === "project" ? "true" : "false"}
            >
              <span className="app-topbar-title-icon" aria-hidden="true">
                <AliIcon name={isProjectlessSurface ? "message" : "folder-open"} size={16} />
              </span>
              <span className="app-topbar-title-text">
                {currentProjectName ?? translate("projectMenu.noProject")}
              </span>
            </button>
            {showConversation || settingsDialogOpen ? <span className="app-topbar-title-separator" aria-hidden="true">/</span> : null}
            {settingsDialogOpen ? (
              <span className="app-topbar-title-path">{translate("sidebar.settings")}</span>
            ) : showConversation && !selectedRoom && selectedSession?.identity ? (
              <DirectTitle refresh={explorerRefreshKey} onAutomation={openAutomation} key={selectedSession.id} session={selectedSession} onDirect={handleSelectSession} onRoom={handleSelectRoom}/>
            ) : showConversation ? (
              <span
                className={`app-topbar-title-path${selectedRoom || selectedSession?.name ? "" : " is-placeholder"}`}
                title={selectedRoom?.name ?? selectedSession?.name ?? translate("i18n.newSession")}
              >
                {selectedRoom?.name ?? selectedSession?.name ?? translate("i18n.newSession")}
              </span>
            ) : null}
          </div>
          {!settingsDialogOpen && (
            <div className="conversation-toolbar-actions">
              {showChat ? (
                <>
                  {currentProjectCwd && topbarGitStatus?.isGitRepository && <GitToolsPopover
                    key={currentProjectCwd}
                    cwd={currentProjectCwd}
                    status={topbarGitStatus}
                    onOpenChanges={handleOpenTaskChanges}
                    onOpenCommit={() => { handleOpenTaskChanges(); setCommitRequest({ cwd: currentProjectCwd, id: Date.now() }); }}
                    onSelectWorktree={(path) => {
                      handleNewSession(`worktree-${Date.now()}`, path);
                      replaceUrlWithoutNextNavigation(`?cwd=${encodeURIComponent(path)}`);
                    }}
                  />}
                  <button
                    className="topbar-control topbar-history-button"
                    type="button"
                    onClick={handleViewFullHistory}
                    disabled={!selectedSession}
                    title={selectedSession ? translate("history.full") : translate("history.unsaved")}
                    aria-label={translate("history.full")}
                    aria-haspopup="dialog"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      height: "100%",
                      padding: "0 12px",
                      background: "none",
                      border: "none",
                      borderTop: "2px solid transparent",
                      color: selectedSession ? "var(--text-muted)" : "var(--text-dim)",
                      cursor: selectedSession ? "pointer" : "not-allowed",
                      opacity: selectedSession ? 1 : 0.45,
                      flexShrink: 0,
                      fontSize: "var(--text-xs)",
                      whiteSpace: "nowrap",
                      transition: "color 0.1s, background 0.1s, opacity 0.1s",
                    }}
                    onMouseEnter={(e) => {
                      if (!selectedSession) return;
                      e.currentTarget.style.color = "var(--text)";
                      e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = selectedSession ? "var(--text-muted)" : "var(--text-dim)";
                      e.currentTarget.style.background = "none";
                    }}
                  >
                    <AliIcon name="history" size={15} />
                    {!isMobile && <span className="topbar-action-label">{translate("history.label")}</span>}
                  </button>
                </>
              ) : null}
              {sideChatEnabled && selectedSession ? (
                <>
                  <button
                    ref={sideChatButtonRef}
                    className={`topbar-control topbar-icon-button ${sideChatStyles.topbarButton}`}
                    type="button"
                    data-testid="topbar-side-chat-button"
                    aria-haspopup="dialog"
                    aria-expanded={sideChatSwitcherOpen}
                    title={translate("sideChat.panelTitle")}
                    aria-label={translate("sideChat.panelTitle")}
                    onClick={() => setSideChatSwitcherOpen((open) => !open)}
                  >
                    <AliIcon name="chat-bubble-plus" size={16} />
                    {sideChat.unreadCount > 0 || sideChat.anyRunning ? (
                      <span
                        className={sideChatStyles.unreadDot}
                        aria-label={translate(sideChat.unreadCount > 0 ? "sideChat.unreadIndicator" : "sideChat.runningIndicator")}
                      />
                    ) : null}
                  </button>
                  <SideChatSwitcherPopover
                    open={sideChatSwitcherOpen}
                    anchorRef={sideChatButtonRef}
                    canCreate={sideChat.canCreate}
                    items={sideChat.items}
                    activeSideChatId={sideChat.activeSideChatId}
                    unreadIds={sideChat.unreadIds}
                    onClose={() => setSideChatSwitcherOpen(false)}
                    onSelect={(sideId) => {
                      sideChat.selectSideChat(sideId);
                      dispatchFocusSideChatComposer(sideId);
                    }}
                    onCreate={(storage) => {
                      void sideChat.openOrCreateSideChat({ storage, forceNew: true }).then(() => {
                        dispatchFocusSideChatComposer();
                      });
                    }}
                    onUnarchive={(sideId) => {
                      void sideChat.setArchivedSideChat(sideId, false);
                    }}
                  />
                </>
              ) : null}
              <button
                className={`topbar-control topbar-icon-button right-panel-toggle ${effectiveRightPanelOpen ? "is-open" : "is-closed"}`}
                type="button"
                data-panel-open={effectiveRightPanelOpen ? "true" : "false"}
                onClick={() => shownSubagent ? closeSubagent() : setRightPanelOpen((value) => !value)}
                aria-controls="file-panel"
                aria-expanded={effectiveRightPanelOpen}
                title={translate(shownSubagent ? "subagent.closeDetails" : rightPanelOpen ? "files.hidePanel" : "files.showPanel")}
                aria-label={translate(shownSubagent ? "subagent.closeDetails" : rightPanelOpen ? "files.hidePanel" : "files.showPanel")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: TOP_BAR_ICON_BUTTON_SIZE,
                  height: "100%",
                  padding: 0,
                  background: effectiveRightPanelOpen ? "var(--bg-selected)" : "none",
                  border: "none",
                  borderTop: effectiveRightPanelOpen ? "2px solid var(--accent)" : "2px solid transparent",
                  borderRadius: "var(--radius-control)",
                  color: effectiveRightPanelOpen ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer",
                  transition: "color 0.1s, background 0.1s",
                }}
              >
                <AliIcon name="layout" size={16} />
              </button>
            </div>
          )}
          {/* Top panel dropdown — shared, only one active at a time */}
          {activeTopPanel && topPanelPos && (
            <div
              ref={topPanelFrameRef}
              className="app-top-panel-frame"
              onMouseEnter={activeTopPanel === "project" ? cancelProjectHoverClose : undefined}
              onMouseLeave={activeTopPanel === "project" ? closeProjectPanelAfterHover : undefined}
              style={{
              position: "absolute",
              top: topPanelPos.top,
              left: topPanelPos.left,
              width: topPanelPos.width,
              maxHeight: "calc(100dvh - 76px)",
              overflowY: "auto",
              zIndex: 500,
            }}>
              {activeTopPanel === "project" && (
                <div
                  className="soft-top-panel"
                  role="menu"
                  aria-label={translate("projectMenu.title")}
                  data-project-menu
                >
                  <div className="soft-top-panel-header">
                    <span className="soft-top-panel-icon" aria-hidden="true">
                      <AliIcon name={isProjectlessSurface ? "message" : "folder-open"} size={15} />
                    </span>
                    <span className="soft-top-panel-heading">
                      <span className="soft-top-panel-title">
                        {currentProjectName ?? translate("projectMenu.noProject")}
                      </span>
                      <span className="soft-top-panel-description" title={currentProjectPath ?? undefined}>
                        {currentProjectPath ?? translate("projectMenu.description")}
                      </span>
                    </span>
                  </div>
                  <div className="soft-top-panel-body">
                    <button
                      className="soft-menu-item"
                      type="button"
                      role="menuitem"
                      disabled={!currentProjectCwd}
                      onClick={handleNewSessionInCurrentProject}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "18px minmax(0, 1fr)",
                        columnGap: 8,
                        cursor: currentProjectCwd ? "pointer" : "not-allowed",
                        opacity: currentProjectCwd ? 1 : 0.5,
                      }}
                    >
                      <span aria-hidden="true" style={{ paddingTop: 2, color: "var(--text-muted)" }}>
                        <AliIcon name="compose" size={14} />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="soft-menu-item-title">{translate("projectMenu.newSession")}</span>
                        <span className="soft-menu-item-description">{translate("projectMenu.newSessionDescription")}</span>
                      </span>
                    </button>
                    <button
                      className="soft-menu-item"
                      type="button"
                      role="menuitem"
                      onClick={handleOpenProjectPicker}
                      style={{ display: "grid", gridTemplateColumns: "18px minmax(0, 1fr)", columnGap: 8, cursor: "pointer" }}
                    >
                      <span aria-hidden="true" style={{ paddingTop: 2, color: "var(--text-muted)" }}>
                        <AliIcon name="project" size={14} />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="soft-menu-item-title">{translate("projectMenu.switchProject")}</span>
                        <span className="soft-menu-item-description">{translate("projectMenu.switchProjectDescription")}</span>
                      </span>
                    </button>
                    <button
                      className="soft-menu-item"
                      type="button"
                      role="menuitem"
                      disabled={!currentProjectCwd}
                      onClick={handleCopyCurrentProjectPath}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "18px minmax(0, 1fr)",
                        columnGap: 8,
                        cursor: currentProjectCwd ? "pointer" : "not-allowed",
                        opacity: currentProjectCwd ? 1 : 0.5,
                      }}
                    >
                      <span aria-hidden="true" style={{ paddingTop: 2, color: projectPathCopied ? "var(--accent)" : "var(--text-muted)" }}>
                        {projectPathCopied ? (
                          <AliIcon name="check" size={14} />
                        ) : (
                          <AliIcon name="copy" size={14} />
                        )}
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="soft-menu-item-title">
                          {translate(projectPathCopied ? "projectMenu.copied" : "projectMenu.copyPath")}
                        </span>
                        <span className="soft-menu-item-description" title={currentProjectCwd ?? undefined}>
                          {currentProjectCwd ?? translate("projectMenu.copyPathDescription")}
                        </span>
                      </span>
                    </button>
                    {!sidebarOpen && (
                      <>
                        <div className="soft-top-panel-divider" />
                        <button
                          className="soft-menu-item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSidebarOpen(true);
                            setActiveTopPanel(null);
                          }}
                          style={{ display: "grid", gridTemplateColumns: "18px minmax(0, 1fr)", columnGap: 8, cursor: "pointer" }}
                        >
                          <span aria-hidden="true" style={{ paddingTop: 2, color: "var(--text-muted)" }}>
                            <AliIcon name="layout" size={14} />
                          </span>
                          <span style={{ minWidth: 0 }}>
                            <span className="soft-menu-item-title">{translate("projectMenu.showSidebar")}</span>
                            <span className="soft-menu-item-description">{translate("projectMenu.showSidebarDescription")}</span>
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
              {activeTopPanel === "taskControls" && (
                <div
                  className="soft-top-panel"
                  role="menu"
                  aria-label={translate("conversationMenu.title")}
                >
                  <div className="soft-top-panel-header">
                    <span className="soft-top-panel-icon" aria-hidden="true">
                      <AliIcon name="ellipsis" size={15} />
                    </span>
                    <span className="soft-top-panel-heading">
                      <span className="soft-top-panel-title">{translate("conversationMenu.title")}</span>
                      <span className="soft-top-panel-description">{translate("conversationMenu.description")}</span>
                    </span>
                  </div>
                  <div className="soft-top-panel-body">
                    <div className="soft-top-panel-section-label">{translate("conversationMenu.actions")}</div>
                    <button
                      className="soft-menu-item"
                      type="button"
                      role="menuitem"
                      onClick={() => setActiveTopPanel("system")}
                      style={{ display: "grid", gridTemplateColumns: "18px minmax(0, 1fr)", columnGap: 8, cursor: "pointer" }}
                    >
                      <span aria-hidden="true" style={{ paddingTop: 2, color: systemPrompt ? "var(--accent)" : "var(--text-muted)" }}>
                        <AliIcon name="file" size={14} />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="soft-menu-item-title">{translate("system.prompt")}</span>
                        <span className="soft-menu-item-description">{translate("conversationMenu.systemPromptDescription")}</span>
                      </span>
                    </button>
                    <div className="soft-top-panel-divider" />
                    {taskControls ? (
                      <>
                        <button
                          className="soft-menu-item"
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={notificationEnabled}
                          disabled={notificationCapability === "unsupported"}
                          onClick={() => void onNotificationToggle()}
                          style={{
                            display: "grid",
                            gridTemplateColumns: "18px minmax(0, 1fr) auto",
                            columnGap: 8,
                            alignItems: "start",
                            cursor: notificationCapability === "unsupported" ? "not-allowed" : "pointer",
                            opacity: notificationCapability === "unsupported" ? 0.5 : 1,
                          }}
                        >
                          <span aria-hidden="true" style={{ paddingTop: 2, color: notificationEnabled ? "var(--accent)" : "var(--text-dim)" }}>
                            <AliIcon name="notification" size={13} />
                          </span>
                          <span style={{ minWidth: 0 }}>
                            <span className="soft-menu-item-title">{translate("taskControls.notifications")}</span>
                            <span className="soft-menu-item-description">
                              {notificationCapability === "unsupported"
                                ? translate("taskControls.notificationsUnsupported")
                                : translate("taskControls.notificationsDescription")}
                            </span>
                          </span>
                          <span className={`soft-switch${notificationEnabled ? " is-on" : ""}`} aria-hidden="true">
                            <span />
                          </span>
                        </button>
                      </>
                    ) : (
                      <div className="soft-top-panel-empty" role="status">{translate("taskControls.loading")}</div>
                    )}
                  </div>
                </div>
              )}
              {activeTopPanel === "language" && (
                <div
                  className="soft-top-panel soft-top-panel-compact"
                  role="menu"
                  aria-label={translate("common.language")}
                >
                  {supportedLocales.map((plugin) => (
                    <button
                      className="soft-menu-item soft-menu-item-single-line"
                      key={plugin.id}
                      type="button"
                      onClick={() => {
                        setLocale(plugin.id as typeof locale);
                        setActiveTopPanel(null);
                      }}
                      role="menuitemradio"
                      aria-checked={locale === plugin.id}
                      style={{
                        display: "flex", alignItems: "center",
                        width: "100%", minHeight: 34,
                        background: locale === plugin.id ? "var(--bg-selected)" : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <span>{plugin.label}</span>
                      {locale === plugin.id ? (
                        <AliIcon name="check" size={13} style={{ color: "var(--accent)" }} />
                      ) : null}
                    </button>
                  ))}
                </div>
              )}
              {activeTopPanel === "system" && (
                <div className="soft-top-panel">
                  <div className="soft-top-panel-header">
                    <span className="soft-top-panel-icon" aria-hidden="true">
                      <AliIcon name="file" size={15} />
                    </span>
                    <span className="soft-top-panel-heading">
                      <span className="soft-top-panel-title">{translate("system.prompt")}</span>
                      <span className="soft-top-panel-description">{translate("system.description")}</span>
                    </span>
                  </div>
                  <div className="soft-top-panel-body">
                    <SystemPromptEditor
                      compact
                      onSaved={handleSystemPromptSaved}
                    />
                  </div>
                </div>
              )}
              {activeTopPanel === "session" && (
                <div className="session-info-popover soft-top-panel" style={{
                  background: "var(--bg-panel)",
                  padding: "12px 16px",
                }}>
                  {sessionStats ? (() => {
                    const sessionRows = [
                       ...(sessionStats.sessionName ? [{ label: translate("session.name"), value: sessionStats.sessionName, copyField: null }] : []),
                       { label: translate("session.file"), value: sessionStats.sessionFile ?? translate("session.inMemory"), copyField: "file" as const },
                       { label: translate("session.id"), value: sessionStats.sessionId, copyField: "id" as const },
                    ];
                    const messageRows = [
                       [translate("session.user"), sessionStats.userMessages.toLocaleString(locale)],
                       [translate("session.assistant"), sessionStats.assistantMessages.toLocaleString(locale)],
                       [translate("session.toolCalls"), sessionStats.toolCalls.toLocaleString(locale)],
                       [translate("session.toolResults"), sessionStats.toolResults.toLocaleString(locale)],
                       [translate("session.total"), sessionStats.totalMessages.toLocaleString(locale)],
                    ];
                    const tokenRows = [
                       [translate("session.input"), sessionStats.tokens.input.toLocaleString(locale)],
                       [translate("session.output"), sessionStats.tokens.output.toLocaleString(locale)],
                       ...(sessionStats.tokens.cacheRead > 0 ? [[translate("session.cacheRead"), sessionStats.tokens.cacheRead.toLocaleString(locale)]] : []),
                       ...(sessionStats.tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), sessionStats.tokens.cacheWrite.toLocaleString(locale)]] : []),
                       [translate("session.total"), sessionStats.tokens.total.toLocaleString(locale)],
                    ];
                    const ctx = contextUsage ?? sessionStats.contextUsage;
                    const formatCompact = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n);
                    const extraTokenRows = [
                       [translate("session.cumulativeCost"), sessionStats.costStatus === "unknown" ? translate("session.costUnknown") : `$${sessionStats.cost.toFixed(4)}${sessionStats.costStatus === "partial" ? ` (${translate("session.costPartial")})` : ""}`],
                       ...(ctx?.contextWindow ? [[translate("session.context"), `${ctx.percent !== null ? `${ctx.percent.toFixed(1)}%` : "?"} / ${formatCompact(ctx.contextWindow)}`]] : []),
                    ];
                    const section = (
                      title: string,
                      sectionRows: string[][],
                      valueAlign: "left" | "right" = "left",
                      compact = false,
                    ) => (
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{title}</div>
                          <div style={{
                            display: "grid",
                            gridTemplateColumns: compact ? "max-content max-content" : "auto minmax(0, 1fr)",
                            columnGap: compact ? 14 : 12,
                            rowGap: 4,
                            justifyContent: compact ? "start" : undefined,
                          }}>
                            {sectionRows.map(([label, value]) => (
                              <div key={`${title}:${label}`} style={{ display: "contents" }}>
                                <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{label}</div>
                                <div style={{
                                  color: "var(--text-muted)",
                                  minWidth: 0,
                                  overflowWrap: compact ? "normal" : "anywhere",
                                  textAlign: valueAlign,
                                  whiteSpace: valueAlign === "right" ? "nowrap" : "normal",
                                }}>{value}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    const copyButton = (field: SessionCopyField, value: string) => {
                      const copied = copiedSessionField === field;
                      return (
                        <button
                          type="button"
                           title={copied ? translate("session.copied") : translate(field === "file" ? "session.copyFile" : "session.copyId")}
                          onClick={() => handleCopySessionField(field, value)}
                          style={{
                            alignSelf: "start",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 22,
                            height: 22,
                            marginTop: -2,
                            color: copied ? "var(--accent)" : "var(--text-dim)",
                            background: "transparent",
                            border: "1px solid var(--border)",
                            borderRadius: 4,
                            cursor: "pointer",
                            flex: "0 0 auto",
                            transition: "color 0.12s, border-color 0.12s, background 0.12s",
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = "var(--accent)";
                            e.currentTarget.style.borderColor = "var(--accent)";
                            e.currentTarget.style.background = "var(--bg-hover)";
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = copied ? "var(--accent)" : "var(--text-dim)";
                            e.currentTarget.style.borderColor = "var(--border)";
                            e.currentTarget.style.background = "transparent";
                          }}
                        >
                          {copied ? (
                            <AliIcon name="check" size={12} />
                          ) : (
                            <AliIcon name="copy" size={12} />
                          )}
                        </button>
                      );
                    };
                    const sessionInfoSection = (
                      <div style={{ minWidth: 0 }}>
                         <div style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.infoSection")}</div>
                        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
                          {sessionRows.map((row) => (
                            <div key={`session-info:${row.label}`} style={{ display: "contents" }}>
                              <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
                              <div style={{
                                color: "var(--text-muted)",
                                minWidth: 0,
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                whiteSpace: "normal",
                              }}>{row.value}</div>
                              <div>{row.copyField ? copyButton(row.copyField, row.value) : null}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );

                    return (
                      <div style={{
                        display: "grid",
                        gridTemplateColumns: isMobile
                          ? "1fr"
                          : "minmax(360px, 1.7fr) minmax(140px, 0.55fr) minmax(190px, 0.75fr)",
                        gap: isMobile ? 16 : 24,
                        fontSize: "var(--text-sm)",
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                      }}>
                        {sessionInfoSection}
                         {section(translate("session.messages"), messageRows)}
                         {section(translate("session.tokens"), [...tokenRows, ...extraTokenRows], "right", true)}
                      </div>
                    );
                  })() : (
                    <div style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)", fontStyle: "italic" }}>
                       {translate("session.load")}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </div>

        <div className="workspace-body">
          <div className="workspace-layout">
            {/* Chat content */}
            <div className="workspace-chat">
            <div style={{ height: "100%", display: settingsDialogOpen ? "none" : "block", visibility: historyDialogOpen && !selectedRoom ? "hidden" : undefined }} aria-hidden={settingsDialogOpen || historyDialogOpen && !selectedRoom} inert={historyDialogOpen && !selectedRoom}>
            {selectedRoom ? (
              <RoomWorkspace
                key={`${sessionKey}:${selectedRoom.id}`}
                initialRoom={selectedRoom}
                onRoomChange={updateSelectedRoom}
                onRoomDeleted={handleRoomDeleted}
                onOpenBrowser={handleRoomBrowser}
                handleRef={roomWorkspaceRef}
              />
            ) : showChat ? (
              <ContinueSubagentContext.Provider value={continueSubagentInChat}><OpenSubagentContext.Provider value={openSubagent}><ChatWindow
                key={sessionKey}
                visible={!settingsDialogOpen}
                historyVisible={historyDialogOpen && !settingsDialogOpen}
                onHistoryControlsChange={setHistoryControls}
                session={selectedSession}
                initialRunning={runningTaskSnapshots.some(snapshot => snapshot.id === selectedSession?.id && (snapshot.runtime === "running" || snapshot.runtime === "stopping"))}
                focusEntryId={focusedEntryId}
                newSessionCwd={effectiveNewSessionCwd}
                newSessionInitialModel={newSessionInitialModel}
                initialPrompt={newSessionInitialPrompt}
                claimInitialPrompt={claimNewSessionInitialPrompt}
                onAgentEnd={handleAgentEnd}
                onSessionCreated={handleSessionCreated}
                onSessionForked={handleSessionForked}
                modelsRefreshKey={modelsRefreshKey}
                chatInputRef={chatInputRef}
                onSystemPromptChange={handleSystemPromptChange}
                onSessionStatsChange={handleSessionStatsChange}
                onSessionStatsPanelOpen={openSessionStatsPanel}
                onContextUsageChange={handleContextUsageChange}
                onOpenFile={handleOpenLinkedFile}
                onCompanionActivityChange={setCompanionActivity}
                characterWallpaperActivity
                onTaskControlsChange={handleTaskControlsChange}
                onOpenTaskChanges={handleOpenTaskChanges}
                onPromptStarted={reportRunFileStart}
                runChangesSummary={runFileChanges && <RunChangesSummary key={`${runFileChanges.sessionId}:${runFileChanges.runId}`}
                  snapshot={runFileChanges} expanded={runFilesOpen} onToggle={toggleRunFiles} />}
                onRenameTask={handleTaskRename}
                onExportTask={handleTaskExport}
                onSlashCommandsChange={setPiSlashCommands}
                onOpenAutomation={openAutomation}
                onCapabilitiesChange={setSessionCapabilities}
                onOpenModels={openModelsSettings}
                onPromptSubmitted={() => {
                  setOnboardingPromptSubmittedKey((key) => key + 1);
                  if (selectedSession?.id) notifySessionActivity(selectedSession.id);
                }}
                sideChatEnabled={sideChatEnabled && !sideChat.parentArchived}
                onOpenSideChat={sideChat.openOrCreateSideChat}
              /></OpenSubagentContext.Provider></ContinueSubagentContext.Provider>
            ) : initialCwdStatus === "validating" ? (
              <div
                role="status"
                style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
              >
                 <div style={{ fontSize: "var(--text-base)", color: "var(--text)" }}>{translate("workspace.opening")}</div>
                <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)" }}>
                  {initialNavigation.requestedCwd}
                </div>
              </div>
            ) : initialCwdStatus === "error" ? (
              <div
                role="alert"
                style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
              >
                 <div style={{ fontSize: "var(--text-base)", color: "#dc2626" }}>{translate("workspace.unable")}</div>
                <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)" }}>
                  {initialNavigation.requestedCwd}
                </div>
                <div style={{ maxWidth: 720, fontSize: "var(--text-sm)" }}>{initialCwdError}</div>
              </div>
            ) : showPlaceholder ? (
              <NewSessionProjectPicker
                key={launcherRequest?.key}
                activeCwd={activeCwd}
                activeProjectRoot={activeProjectRoot}
                initialProject={launcherRequest?.project}
                chatInputRef={chatInputRef}
                onLaunch={handleNewSessionLaunch}
                onProjectSelected={setOnboardingProjectCwd}
                projectPickerRequestKey={onboardingProjectPickerRequestKey}
                modelsRefreshKey={modelsRefreshKey}
              />
            ) : null}
            </div>
            {settingsPage}
            {historyDialogOpen && selectedSession && !selectedRoom && !settingsDialogOpen ? <SessionHistoryWorkbench
              key={selectedSession.id} sessionId={selectedSession.id} sessionName={selectedSession.name}
              location={historyLocation} controls={historyControls} onClose={closeFullHistory} onLocation={navigateHistory}
              onOpenFile={handleOpenLinkedFile} onRelated={openRelatedHistory} /> : null}
            </div>
            {companionOpen && !desktopChrome && !settingsDialogOpen ? <CompanionPet
              open
              onOpenChange={setCompanionOpen}
              activity={companionActivity}
              canSendPhrase={canSendCompanionPhrase(companionActivity.status, showChat)}
              onSendPhrase={handleSendCompanionPhrase}
              preferences={companionPreferences}
              setPreferences={setCompanionPreferences}
              activePet={activeCompanionPet}
              onRequestSpeech={companionPreferences.interactionModel ? requestCompanionInteraction : undefined}
            /> : null}
          </div>
        </div>
      </div>

      <div
        aria-hidden="true"
        className={`right-panel-overlay-backdrop${effectiveRightPanelOpen && !effectiveRightPanelMaximized ? " is-open" : ""}`}
        onClick={() => shownSubagent ? closeSubagent() : setRightPanelOpen(false)}
      />
      {effectiveRightPanelOpen && !effectiveRightPanelMaximized && !shownSubagent && (
        <div
          {...rightPanelResizer.separatorProps}
          onPointerMove={(event) => {
            rightPanelResizer.separatorProps.onPointerMove(event);
            const liveWidth = rightPanelResizer.panelRef.current?.style.getPropertyValue("--right-panel-width");
            if (liveWidth) event.currentTarget.closest<HTMLElement>(".app-shell")?.style.setProperty("--right-panel-width", liveWidth);
          }}
          aria-controls="file-panel"
          className={`panel-resize-handle right-panel-resize-handle${rightPanelResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="right-panel"
          title={`${translate("layout.resizeFilePanel")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Right workspace: Review and Files stay mounted so edits and scroll positions survive tab switches. */}
      <div
        ref={rightPanelResizer.panelRef}
        id="file-panel"
        data-subagent-panel={shownSubagent ? "true" : undefined}
        data-subagent-wide={shownSubagent && subagentInspectorWide ? "true" : undefined}
        aria-hidden={!effectiveRightPanelOpen}
        inert={!effectiveRightPanelOpen ? true : undefined}
        className={`right-panel-container${effectiveRightPanelOpen ? " right-panel-open" : " right-panel-closed"}${effectiveRightPanelMaximized ? " right-panel-maximized" : ""}${rightPanelIsResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${rightPanelResizer.width}px`,
          "--subagent-panel-width": `${subagentPanelResizer.width}px`,
          display: "flex",
          flexDirection: "column",
          borderLeft: "1px solid var(--border)",
          background: "var(--bg)",
        } as React.CSSProperties}
      >
        {shownSubagent && (
          <ContinueSubagentContext.Provider value={continueSubagentInChat}>
            <SubagentInspector
              key={`${shownSubagent.parentSessionId}:${shownSubagent.agentId}`}
              selection={shownSubagent}
              onClose={closeSubagent}
              onSelect={setSubagentSelection}
              modal={rightPanelOverlayMode || isMobile}
              expandedWidth={subagentInspectorWide}
              onToggleWidth={() => {
                const nextWide = !subagentInspectorWide;
                subagentPanelResizer.setWidth(nextWide ? Math.min(560, window.innerWidth * 0.48) : SUBAGENT_PANEL_DEFAULT_WIDTH);
                setSubagentInspectorWide(nextWide);
              }}
              cwd={workspaceCwd ?? undefined}
              onOpenFile={handleOpenLinkedFile}
              resizeHandle={!isMobile && <div
                {...subagentPanelResizer.separatorProps}
                aria-controls="subagent-inspector-body"
                className={`panel-resize-handle subagent-panel-resize-handle${subagentPanelResizer.isResizing ? " is-resizing" : ""}`}
                data-resize-handle="subagent-panel"
                title={`${translate("subagent.resizeDetails")}: ${translate("layout.resizeHint")}`}
              />}
            />
          </ContinueSubagentContext.Provider>
        )}
        {rightPanelHasOpened || rightPanelOpen ? <div hidden={Boolean(shownSubagent)} style={{ height: "100%", minHeight: 0 }}><RightPanel
          ref={rightPanelRef}
          answerNavigation={answerNavigation.request}
          onAnswerNavigationConsumed={answerNavigation.consume}
          activeTab={visibleRightPanelTab}
          onActiveTabChange={setRightPanelTab}
          shortcutLabels={shortcutLabels}
          fileNavMode={fileNavMode}
          onFileNavModeChange={setFileNavMode}
          filePaneLayout={filePaneLayout}
          onFilePaneLayoutChange={setFilePaneLayout}
          runFileChanges={runFileChanges}
          onRefreshRunChanges={refreshRunFileChanges}
          openTools={openRightPanelTools}
          onOpenToolsChange={setOpenRightPanelTools}
          onCloseWorkflowTab={closeWorkflowTab}
          maximized={rightPanelMaximized}
          onMaximizedChange={setRightPanelMaximized}
          onClosePanel={handleCloseRightPanel}
          cwd={workspaceCwd}
          onChooseProject={handleOnboardingChooseProject}
          refreshKey={explorerRefreshKey}
          commitRequest={commitRequest}
          active={effectiveRightPanelOpen && !shownSubagent}
          fileTabs={fileTabs}
          activeFileTabId={activeFileTabId}
          canReopenClosedFileTab={Boolean(reopenableClosedFileTab)}
          onSelectFileTab={setActiveFileTabId}
          onCloseFileTab={handleCloseFileTab}
          onCloseOtherFileTabs={handleCloseOtherFileTabs}
          onCloseFileTabsToRight={handleCloseFileTabsToRight}
          onMoveFileTab={handleMoveFileTab}
          onReopenClosedFileTab={handleReopenClosedFileTab}
          onOpenFile={handleOpenFile}
          onDirtyChange={handleFileDirtyChange}
          onRefresh={handleExplorerRefresh}
          onMention={handleAtMention}
          onMentions={handleAtMentions}
          onMentionLines={handleFileLineMention}
          selectedAutomationId={selectedAutomationId}
          contextHeader={selectedRoom ? <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border)", fontSize: "var(--text-sm)" }}>
            <span>{translate("roomUx.teamWorkspace")}</span><select aria-label={translate("roomUx.memberWorkspace")} value={roomPanelMember?.binding.sessionId ?? ""}
              onChange={(event) => setRoomBrowser({ roomId: selectedRoom.id, sessionId: event.target.value, manual: true })}
              style={{ minWidth: 0, flex: 1, color: "var(--text)", background: "var(--bg-panel)", padding: 4 }}>
              {selectedRoom.members.map((member) => <option key={member.memberId} value={member.binding.sessionId}>{member.profile.name}</option>)}
            </select>
          </div> : undefined}
          sessionId={rightPanelSessionId}
          sessionName={selectedRoom ? roomPanelMember?.profile.name : selectedSession?.name}
          sessionRunning={Boolean(taskControls?.disabled)}
          onOpenShellSettings={handleOpenShellSettings}
          onGuideAgent={handleGuideAgent}
          onSelectAutomation={setSelectedAutomationId}
          onAutomationChanged={handleAutomationChanged}
          capabilities={selectedRoom ? null : sessionCapabilities}
          sideChat={sideChat.panelProps}
        /></div> : null}
      </div>
    {/* File panel toggle — always visible at top-right */}
    </div>
    {commandPaletteOpen ? (
      <CommandPalette
        open
        commands={paletteCommands}
        context={commandContext}
        search={searchPaletteCommands}
        onRun={runPaletteCommand}
        onClose={() => setCommandPaletteOpen(false)}
      />
    ) : null}
    {desktopUpdateState ? (
      <DesktopUpdateDialog
        locale={locale}
        open={desktopUpdateDialogOpen}
        state={desktopUpdateState}
        onClose={() => setDesktopUpdateDialogOpen(false)}
        onDownload={handleOpenDesktopUpdate}
        onInstall={handleInstallDesktopUpdate}
        onRetry={handleRetryDesktopUpdate}
      />
    ) : null}
    <FirstRunOnboarding
      modelCwd={projectCwd ?? activeCwd}
      modelsRefreshKey={modelsRefreshKey}
      projectReady={Boolean(onboardingProjectPath)}
      projectName={onboardingProjectPath ? getFileName(onboardingProjectPath) || onboardingProjectPath : null}
      promptSubmittedKey={onboardingPromptSubmittedKey}
      restartKey={onboardingRestartKey}
      settingsOpen={settingsDialogOpen}
      onOpenModels={() => openSettings("models")}
      onChooseProject={handleOnboardingChooseProject}
      onPrepareFirstPrompt={handlePrepareFirstPrompt}
    />
    <ConfirmationHost />
    <SideChatCloseConfirmDialog
      open={Boolean(sideChat.pendingCloseConfirm)}
      onCancel={sideChat.cancelCloseConfirm}
      onConfirm={sideChat.confirmCloseTemporary}
    />
    </HtmlPreviewProvider>
    </AnswerLinkProvider>
  );
}
