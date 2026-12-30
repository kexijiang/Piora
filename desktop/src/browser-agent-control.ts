import { isAbsolute } from "node:path";
import { BrowserCdpRecovery } from "./browser-cdp-recovery.js";
import { BrowserInteractionWaits } from "./browser-interaction-wait.js";
import { BROWSER_LOGIN_STATE_SCRIPT, browserLoginCompleted, LOGIN_VERIFICATION_DELAY_MS, readBrowserLoginState, type BrowserLoginState } from "./browser-login.js";
import {
  ACTIVE_ELEMENT_PASSWORD_SCRIPT,
  AGENT_OFFSCREEN_BOUNDS,
  AGENT_VIEWPORT,
  AUTO_IDLE_MS,
  BRIDGE_UNAVAILABLE_ERROR,
  CDP_TIMEOUT_MS,
  EVALUATE_DISABLED_ERROR,
  EVALUATE_PAGE_CHANGED_ERROR,
  ISOLATED_WORLD_ID,
  InFlightCounter,
  MANUAL_BROWSER_SESSION_ID,
  MAX_SNAPSHOT_NODES,
  NAVIGATION_TIMEOUT_MS,
  PASSWORD_FOCUS_UNCONFIRMED_ERROR,
  REFS_INVALID_ERROR,
  RELOAD_NOTICE,
  RENDERER_CRASHED_ERROR,
  REQUEST_TIMEOUT_MS,
  UPLOAD_PAGE_CHANGED_ERROR,
  abortReason,
  assertAgentTabCapacity,
  buildKeyDispatchEvents,
  browserUploadNotice,
  captureFileChooser,
  createPendingRequestTable,
  elementCenterInvocation,
  focusInvocation,
  formatSnapshot,
  httpUrl,
  isNonFatalNavigationError,
  navigationFailure,
  navigationTokenTabId,
  referencedTypeTargetIsFrame,
  resolveOwnedTab,
  scrollInvocation,
  sensitivePageNotice,
  unreferencedTypeFocus,
  uploadTargetInvocation,
  SNAPSHOT_COLLECT_SCRIPT,
  WAITING_FOR_USER_ERROR,
  type OwnedTabCandidate,
  type SnapshotNode,
} from "./browser-agent-logic.js";
import {
  FRAME_DETACHED_ERROR,
  MAX_SNAPSHOT_FRAMES,
  buildElementCenterScript,
  buildFrameUploadTargetScript,
  buildSnapshotCollectScript,
  deriveFrameOrigin,
  formatFrameList,
  formatFrameNavigationToken,
  formatMultiFrameSnapshot,
  parseElementRef,
  parseFrameNavigationToken,
  resolveFrameTarget,
  safeBrowserRef,
  type FrameDescriptor,
  type FrameSnapshotSection,
} from "./browser/frame-logic.js";
import { BrowserFrameRegistry, type CdpEventPayload } from "./browser/frame-registry.js";
import { BrowserPreview, isPreviewRequest } from "./browser/preview.js";
import { DEFAULT_TAB_POLICY, finishedTaskCleanup, type BrowserTabPolicy, type TabEligibility } from "./browser/tab-policy.js";

export interface BrowserAgentTabState extends OwnedTabCandidate {
  pinned?: boolean;
  sleepProtected?: boolean;
  userManaged?: boolean;
  vaultProtected?: boolean;
  url: string;
  title: string;
  unloaded: boolean;
}

export interface BrowserAgentActivity {
  sessionId: string;
  tabId: string | null;
  operating: boolean;
  recovering?: boolean;
  waiting?: boolean;
  reason?: string;
  purpose?: "login" | "confirmation";
}

export interface BrowserAgentHost {
  finishLogin?(tabId: string, authenticated?: boolean): string;
  recoverLogin?(tabId: string, signal: AbortSignal): Promise<{ status: string; tabId: string }>;
  mainWebContentsId: number;
  now(): number;
  platform: string;
  log: {
    info(message: string, details?: unknown): void;
    warn(message: string, details?: unknown): void;
  };
  listTabs(): BrowserAgentTabState[];
  tabPolicy?(): BrowserTabPolicy;
  tabsChanged?(): void;
  forgetSession?(sessionId: string): void;
  ensureReady(tabId: string): Promise<void>;
  createTab(sessionId: string, url: string): BrowserAgentTabState;
  closeTab(tabId: string, removingSession?: boolean): void;
  loadURL(tabId: string, url: string): Promise<void>;
  goBack(tabId: string): Promise<void> | void;
  goForward(tabId: string): Promise<void> | void;
  reload(tabId: string): Promise<void> | void;
  discardTab(tabId: string): void;
  restoreTab(tabId: string): Promise<void>;
  isShowing(tabId: string): boolean;
  panelBounds(): { x: number; y: number; width: number; height: number } | null;
  presentDevice?(tabId: string, bounds: { x: number; y: number; width: number; height: number }, force?: boolean): boolean;
  deviceInputScale?(tabId: string): number;
  setBounds(tabId: string, bounds: { x: number; y: number; width: number; height: number }): void;
  attach(tabId: string): void;
  detach(tabId: string): void;
  setBackgroundThrottling(tabId: string, allowed: boolean): void;
  capturePage(tabId: string, options: { stayHidden: boolean; stayAwake: boolean }): Promise<{ byteLength: number; base64: string }>;
  capturePreview?(tabId: string, size: "card" | "expanded"): Promise<string | null>;
  previewReady?(tabId: string): boolean;
  previewVisibilityChanged?(tabId: string): void;
  executeIsolated(tabId: string, worldId: number, code: string, userGesture?: boolean): Promise<unknown>;
  executeMain?(tabId: string, code: string): Promise<unknown>;
  /** Tab id, main-frame navigation epoch, and URL. Different for each tab, including same-URL navigations. */
  navigationToken(tabId: string): string;
  activateSessionTab?(sessionId: string, tabId: string): void;
  debuggerAttach(tabId: string, version: string): void;
  debuggerDetach(tabId: string): void;
  debuggerIsAttached(tabId: string): boolean;
  debuggerSend(tabId: string, method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  onTabEvent(
    tabId: string,
    event: "render-process-gone" | "debugger-detach" | "destroyed" | "file-chooser-opened" | "cdp-event",
    handler: (payload?: unknown) => void,
  ): () => void;
  pushActivity(activity: BrowserAgentActivity): void;
}

export interface BrowserAgentRequest {
  taskFinished?: boolean;
  requestId: string;
  sessionId: string;
  action: string;
  tabId?: string;
  frame?: string;
  url?: string;
  selector?: string;
  ref?: string;
  files?: string[];
  text?: string;
  key?: string;
  submit?: boolean;
  deltaX?: number;
  deltaY?: number;
  x?: number;
  y?: number;
  tabIndex?: number;
  fullPage?: boolean;
  reason?: string;
  purpose?: "login" | "confirmation";
  waitId?: string;
  confirmed?: boolean;
  navigationToken?: string;
}

export interface BrowserAgentResponse {
  type: "pi-desktop:browser-agent-response";
  requestId: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface BrowserAgentControlOptions {
  recoveryDelayMs?: number;
  cdpTimeoutMs?: number;
  requestTimeoutMs?: number;
  navigationTimeoutMs?: number;
  idleUnloadMs?: number;
  autoIdleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  setIntervalTimer?: (fn: () => void, ms: number) => unknown;
  clearIntervalTimer?: (handle: unknown) => void;
}

const MAX_ACTIVE_BROWSER_REQUESTS = 4;

interface CommandEntry {
  tabId: string;
  timer: unknown;
  reject: (error: Error) => void;
}

interface FileChooserEvent {
  frameId?: string;
  backendNodeId?: number;
  mode?: string;
  sessionId?: string;
}

interface TabMeta {
  agentOpened: boolean;
  openedInTask?: boolean;
  refsInvalid: boolean;
  reloadedNotice: boolean;
}

const ACTIONS = new Set([
  "open", "back", "forward", "reload", "frames", "snapshot", "click", "upload", "type", "press", "scroll",
  "screenshot", "tabs", "new_tab", "switch_tab", "close_tab", "idle", "session_closed", "evaluate",
  "recover_login", "evaluate_check", "wait_begin", "wait_check", "wait_end",
]);

function limited(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > max) throw new Error("Browser argument is too long.");
  return text;
}

export class BrowserAgentControl {
  readonly preview: BrowserPreview;
  // A cancelled RPC can settle before its underlying CDP or navigation promise.
  private readonly outstanding = new Map<string, number>();
  private readonly deferredIdle = new Set<string>();
  private readonly uploadingTabs = new Set<string>();
  private readonly host: BrowserAgentHost;
  private readonly cdpTimeoutMs: number;
  private readonly navigationTimeoutMs: number;
  private readonly idleUnloadMs: number | undefined;
  private readonly autoIdleMs: number;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly clearIntervalTimer: (handle: unknown) => void;
  private readonly pending: ReturnType<typeof createPendingRequestTable>;
  private readonly inflight = new InFlightCounter();
  private readonly agentTabs = new Map<string, string>();
  private readonly sessionActive = new Map<string, boolean>();
  private readonly waiting = new Map<string, string>();
  private readonly waitIds = new Map<string, string>();
  private readonly loginWaits = new Map<string, { tabId: string; before: BrowserLoginState | null; candidateUrl: string; candidateSince: number; samples: number }>();
  private readonly interactionWaits: BrowserInteractionWaits;
  private readonly frames: BrowserFrameRegistry;
  private readonly meta = new Map<string, TabMeta>();
  private readonly lastUsed = new Map<string, number>();
  private readonly lastRequestAt = new Map<string, number>();
  private readonly requestDepth = new Map<string, number>();
  private readonly surfaceUpdates = new Map<string, Promise<void>>();
  private readonly recovery: BrowserCdpRecovery;
  private readonly metrics = new Set<string>();
  private readonly presented = new Set<string>();
  private readonly selfChecked = new Set<string>();
  private readonly watched = new Set<string>();
  private readonly unsubscribers = new Map<string, Array<() => void>>();
  private readonly commands = new Map<number, CommandEntry>();
  private commandSeq = 0;
  private readonly idleTimer: unknown;
  private stopped = false;

  constructor(host: BrowserAgentHost, options: BrowserAgentControlOptions = {}) {
    this.host = host;
    this.recovery = new BrowserCdpRecovery(async tabId => {
      const tab = this.tab(tabId);
      if (!tab || tab.closed || tab.unloaded || this.stopped) return;
      if (tab.vaultProtected || this.preview.owns(tab.sessionId) || this.waiting.has(tab.sessionId)) {
        throw new Error("Browser tab is under user control.");
      }
      // Reconnect only this debugger. A reload could lose unsaved forms or repeat a POST.
      this.detachQuiet(tabId);
      this.ensureDebugger(tabId);
      await this.runTabOp(tabId, () => this.host.debuggerSend(tabId, "Runtime.getHeapUsage", {}),
        this.cdpTimeoutMs, "Browser health check timed out");
    }, tabId => {
      const tab = this.tab(tabId);
      if (!tab || tab.closed || this.stopped || this.agentTabs.get(tab.sessionId) !== tabId) return;
      this.publish(tab.sessionId);
      if (!this.recovery.active(tabId)) this.afterVisibilityChange();
    }, options.recoveryDelayMs);
    this.preview = new BrowserPreview(host, {
      target: id => this.currentTab(id),
      waiting: id => this.waiting.has(id),
      busy: id => this.outstanding.has(id) || this.requestDepth.has(id),
      invalidate: tabId => {
        this.metaOf(tabId).refsInvalid = true;
        this.frames.invalidateSnapshot(tabId);
      },
    });
    this.interactionWaits = new BrowserInteractionWaits((tabId, script) => this.runTabOp(tabId,
      () => this.host.executeIsolated(tabId, ISOLATED_WORLD_ID, script), 500, "Browser interaction observation timed out"), () => this.host.now());
    this.frames = new BrowserFrameRegistry({
      send: (tabId, method, params, sessionId) => this.command(tabId, method, params ?? {}, sessionId),
      onCdpEvent: (tabId, handler) => this.host.onTabEvent(tabId, "cdp-event", (payload) => {
        if (payload && typeof payload === "object" && typeof (payload as { method?: unknown }).method === "string") {
          handler(payload as CdpEventPayload);
        }
      }),
      log: this.host.log,
    });
    this.cdpTimeoutMs = options.cdpTimeoutMs ?? CDP_TIMEOUT_MS;
    this.navigationTimeoutMs = options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS;
    this.idleUnloadMs = options.idleUnloadMs;
    this.autoIdleMs = options.autoIdleMs ?? AUTO_IDLE_MS;
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.clearIntervalTimer = options.clearIntervalTimer ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
    this.pending = createPendingRequestTable({
      timeoutMs: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
      ...(options.setTimer ? { setTimer: options.setTimer } : {}),
      clearTimer: this.clearTimer,
    });
    const setIntervalTimer = options.setIntervalTimer ?? ((fn: () => void, ms: number) => {
      const timer = setInterval(fn, ms);
      timer.unref?.();
      return timer;
    });
    this.idleTimer = setIntervalTimer(() => {
      try { this.sweepIdle(); } catch (error) {
        this.host.log.warn("Browser agent idle sweep failed", error);
      }
      void this.sweepAutoIdle().catch((error) => {
        this.host.log.warn("Browser agent auto-idle failed", error);
      });
    }, 60_000);
  }

  inFlight(tabId: string): number {
    return this.inflight.count(tabId);
  }

  agentTabId(sessionId: string): string | null {
    return this.agentTabs.get(sessionId) ?? null;
  }

  status(sessionId: string): Omit<BrowserAgentActivity, "sessionId"> & { waiting: boolean } {
    const waiting = this.waiting.has(sessionId);
    return {
      tabId: this.agentTabId(sessionId),
      ...(this.recovery.active(this.agentTabId(sessionId) ?? "") ? { recovering: true } : {}),
      operating: this.sessionActive.get(sessionId) === true,
      waiting,
      ...(waiting ? { reason: this.waiting.get(sessionId) ?? "" } : {}),
      ...(waiting ? { purpose: this.loginWaits.has(sessionId) ? "login" as const : "confirmation" as const } : {}),
    };
  }

  noteUsed(tabId: string): void {
    this.lastUsed.set(tabId, this.host.now());
  }

  noteUserInteraction(sessionId: string, tabId: string): void {
    if (this.host.isShowing(tabId)) this.interactionWaits.noteInput(sessionId, tabId);
  }

  heldTabs(): Array<{ id: string; bounds: { x: number; y: number; width: number; height: number } }> {
    const held: Array<{ id: string; bounds: { x: number; y: number; width: number; height: number } }> = [];
    const seen = new Set<string>();
    const consider = (tabId: string) => {
      if (seen.has(tabId) || this.host.isShowing(tabId)) return;
      const tab = this.tab(tabId);
      if (!tab || tab.closed || tab.unloaded || tab.vaultProtected) return;
      seen.add(tabId);
      held.push({ id: tabId, bounds: { ...AGENT_OFFSCREEN_BOUNDS } });
    };
    for (const [sessionId, tabId] of this.agentTabs) {
      if (this.waiting.has(sessionId)) {
        consider(tabId);
        continue;
      }
      if (this.sessionActive.get(sessionId) !== true) continue;
      consider(tabId);
    }
    // A one-off action may briefly override a non-current tab. Keep it attached
    // until that action releases the override, or the next visibility pass
    // would detach it before capture and input can finish.
    for (const tabId of this.metrics) consider(tabId);
    return held;
  }

  afterVisibilityChange(): void {
    if (this.stopped) return;
    for (const [sessionId, tabId] of this.agentTabs) {
      if (!this.waiting.has(sessionId) && this.sessionActive.get(sessionId) !== true) continue;
      // A restored WebContents is not ready for CDP until prepare() rebinds its debugger.
      if (!this.watched.has(tabId)) continue;
      const tab = this.tab(tabId);
      if (!tab || tab.closed || tab.unloaded || tab.vaultProtected || this.recovery.active(tabId)) continue;
      // prepareSurface already reconciles visibility after each await. Avoid
      // adding one rejection handler per resize event to the same operation.
      if (this.surfaceUpdates.has(tabId)) continue;
      void this.prepareSurface(tabId).catch(error => {
        if (this.stopped || this.agentTabs.get(sessionId) !== tabId || this.recovery.active(tabId)) return;
        const current = this.tab(tabId);
        if (!current || current.closed || current.unloaded || /Browser tab is closed/i.test(String(error))) return;
        this.host.log.warn("Browser agent visibility sync failed", error);
      });
    }
  }

  cancel(requestId: string): void {
    this.preview.cancel(requestId);
    this.pending.cancel(requestId, new Error("Browser action aborted"));
  }

  failAll(message: string): void {
    this.recovery.dispose();
    this.deferredIdle.clear();
    this.preview.reset();
    this.pending.failAll(new Error(message));
    for (const [id, entry] of this.commands) {
      this.clearTimer(entry.timer);
      this.commands.delete(id);
      entry.reject(new Error(message));
    }
  }

  /** Drop every session back to idle. Does not reject in-flight requests. */
  async idleAll(): Promise<string[]> {
    const sessions = new Set<string>([
      ...this.sessionActive.keys(),
      ...this.agentTabs.keys(),
      ...this.waiting.keys(),
    ]);
    const idled: string[] = [];
    for (const sessionId of sessions) {
      if (!sessionId || sessionId === MANUAL_BROWSER_SESSION_ID) continue;
      this.waiting.delete(sessionId);
      this.waitIds.delete(sessionId);
      this.loginWaits.delete(sessionId);
      this.interactionWaits.delete(sessionId);
      try {
        await this.restoreSession(sessionId);
      } catch (error) {
        this.host.log.warn("Browser agent idle failed", error);
      }
      idled.push(sessionId);
    }
    return idled;
  }

  destroy(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearIntervalTimer(this.idleTimer);
    this.failAll("Browser agent control stopped");
    void this.idleAll();
    for (const unsubs of this.unsubscribers.values()) {
      for (const unsubscribe of unsubs) unsubscribe();
    }
    this.unsubscribers.clear();
    this.frames.clearAll();
  }

  private policy(): BrowserTabPolicy {
    return this.host.tabPolicy?.() ?? DEFAULT_TAB_POLICY;
  }

  private protectedTab(tab: BrowserAgentTabState): boolean {
    const { id, sessionId } = tab;
    return !!(tab.closed || tab.pinned || tab.vaultProtected || tab.sleepProtected
      || this.waiting.has(sessionId) || this.preview.owns(sessionId)
      || this.requestDepth.has(sessionId) || this.outstanding.has(sessionId)
      || this.inFlight(id) || this.surfaceUpdates.has(id) || this.recovery.active(id)
      || (this.sessionActive.get(sessionId) && this.agentTabs.get(sessionId) === id)
      || (!tab.unloaded && this.host.isShowing(id)));
  }

  /** Bulk operations and the UI share a single snapshot of eligible pages. */
  tabEligibility(sessionId?: string, tabs = this.host.listTabs()): TabEligibility {
    const idle = new Set<string>(), sleepable = new Set<string>();
    for (const tab of tabs) {
      if ((sessionId && sessionId !== tab.sessionId) || this.protectedTab(tab)) continue;
      const owned = this.meta.get(tab.id)?.agentOpened;
      if (owned && tab.sessionId !== MANUAL_BROWSER_SESSION_ID && !tab.userManaged && !this.sessionActive.get(tab.sessionId)) {
        idle.add(tab.id);
      }
      // Only native hosts reporting protection for edits can opt manual pages into sleep.
      if (!tab.unloaded && (owned || tab.sleepProtected === false)) sleepable.add(tab.id);
    }
    return { idle, sleepable };
  }

  idleTabIds(sessionId?: string): string[] {
    return [...this.tabEligibility(sessionId).idle];
  }

  closeIdleTabs(sessionId: string): void {
    this.closeIdleTabIds(this.idleTabIds(sessionId));
  }

  private finishTask(sessionId: string, completed: boolean): void {
    const final = this.agentTabs.get(sessionId);
    const tabs = this.sessionTabs(sessionId);
    const created = new Set<string>();
    for (const tab of tabs) {
      const meta = this.meta.get(tab.id);
      if (!meta?.openedInTask) continue;
      created.add(tab.id);
      delete meta.openedInTask;
    }
    if (!completed || !final || !created.size || !this.policy().tidyOnFinish) return;
    const candidates = new Set(this.idleTabIds(sessionId).filter(id => created.has(id)));
    this.closeIdleTabIds(finishedTaskCleanup(tabs, candidates, final));
  }

  private closeIdleTabIds(ids: string[]): void {
    for (const id of ids) {
      const tab = this.tab(id);
      if (!tab || this.protectedTab(tab)) continue;
      this.host.closeTab(id);
      this.forgetTab(id, tab.sessionId);
      this.publish(tab.sessionId);
    }
  }

  private unwatchTab(id: string): void {
    for (const unsubscribe of this.unsubscribers.get(id) ?? []) unsubscribe();
    this.unsubscribers.delete(id);
    this.watched.delete(id);
    this.recovery.forget(id);
    this.onDebuggerDetach(id);
    this.selfChecked.delete(id);
  }

  forgetTab(id: string, sessionId: string): void {
    this.unwatchTab(id);
    this.meta.delete(id);
    this.lastUsed.delete(id);
    if (this.agentTabs.get(sessionId) === id) this.agentTabs.delete(sessionId);
  }

  /** Apply the soft live-page budget without removing any tab, even when all pages are busy. */
  sweepIdle(now = this.host.now(), keepId?: string, sleepSession?: string): string[] {
    const policy = this.policy();
    const idleMs = this.idleUnloadMs ?? policy.idleMinutes * 60_000;
    const live = this.host.listTabs().filter(tab => !tab.closed && !tab.unloaded);
    const { sleepable } = this.tabEligibility(sleepSession, live);
    const candidates = live.filter(tab => {
      if (!this.lastUsed.has(tab.id)) this.lastUsed.set(tab.id, now);
      return tab.id !== keepId && sleepable.has(tab.id);
    }).sort((a, b) => this.lastUsed.get(a.id)! - this.lastUsed.get(b.id)!);
    const unloaded: string[] = [];
    for (const tab of candidates) {
      if (!sleepSession && live.length - unloaded.length <= policy.residentLimit && now - this.lastUsed.get(tab.id)! < idleMs) break;
      this.unwatchTab(tab.id);
      this.detachQuiet(tab.id);
      this.frames.clearTab(tab.id);
      this.host.discardTab(tab.id);
      const meta = this.metaOf(tab.id);
      meta.refsInvalid = true;
      meta.reloadedNotice = true;
      unloaded.push(tab.id);
    }
    if (unloaded.length) this.host.tabsChanged?.();
    return unloaded;
  }

  /** Idle sessions that stayed active with no browser request and are not waiting on the user. */
  async sweepAutoIdle(now = this.host.now()): Promise<string[]> {
    const idled: string[] = [];
    for (const sessionId of [...this.sessionActive.keys()]) {
      if (this.sessionActive.get(sessionId) !== true) continue;
      if (this.waiting.has(sessionId) || this.preview.owns(sessionId)) continue;
      if ((this.requestDepth.get(sessionId) ?? 0) > 0) continue;
      const last = this.lastRequestAt.get(sessionId);
      if (last === undefined || now - last < this.autoIdleMs) continue;
      this.host.log.info(`[browser-agent] auto-idle sessionId=${sessionId}`);
      try {
        await this.idle(sessionId);
      } catch (error) {
        this.host.log.warn("Browser agent auto-idle failed", error);
        continue;
      }
      idled.push(sessionId);
    }
    return idled;
  }

  async handleRequest(message: unknown): Promise<BrowserAgentResponse> {
    const requestId = message && typeof message === "object" && typeof (message as { requestId?: unknown }).requestId === "string"
      ? (message as { requestId: string }).requestId
      : "";
    try {
      if (!this.stopped && isPreviewRequest(message)) {
        const value = await this.preview.handle(message);
        if (message.action === "preview_cancel" && !this.preview.owns(message.sessionId)
          && this.deferredIdle.delete(message.sessionId)) await this.idle(message.sessionId);
        return { type: "pi-desktop:browser-agent-response", requestId, ok: true, value };
      }
      const request = normalizeRequest(message);
      if (!request) return { type: "pi-desktop:browser-agent-response", requestId, ok: false, error: "Invalid browser agent request" };
      const value = await this.execute(request);
      if (request.action === "idle") {
        this.finishTask(request.sessionId, !!request.taskFinished);
        // The initial activity notification ran while this request still held the session.
        this.host.tabsChanged?.();
      }
      if (request.action === "new_tab" || request.action === "open" || request.action === "switch_tab" || request.action === "idle") {
        this.sweepIdle();
      }
      return { type: "pi-desktop:browser-agent-response", requestId: request.requestId, ok: true, value };
    } catch (error) {
      return {
        type: "pi-desktop:browser-agent-response",
        requestId,
        ok: false,
        error: error instanceof Error ? error.message : "Browser agent request failed",
      };
    }
  }

  private async execute(request: BrowserAgentRequest): Promise<unknown> {
    if (this.stopped) throw new Error(BRIDGE_UNAVAILABLE_ERROR);
    if (request.action === "idle" && this.preview.owns(request.sessionId)) {
      this.deferredIdle.add(request.sessionId);
      return { action: "idle", deferred: true };
    }
    if (request.action === "session_closed") this.preview.clear(request.sessionId);
    else this.preview.assertAvailable(request.sessionId, request.action);
    this.deferredIdle.delete(request.sessionId);
    const controller = new AbortController();
    this.pending.track(request.requestId, controller, request.action === "recover_login" ? 75_000 : undefined);
    const signal = controller.signal;
    this.bumpRequests(request.sessionId, 1);
    try {
      if (request.action === "upload") {
        try {
          const value = await this.trackOperation(request.sessionId, () => this.dispatch(request, signal));
          this.throwIfAborted(signal);
          return value;
        } catch (error) {
          this.throwIfAborted(signal);
          throw error;
        }
      }
      return await new Promise((resolve, reject) => {
        const onAbort = () => reject(abortReason(signal, "Browser action aborted"));
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        this.trackOperation(request.sessionId, () => this.dispatch(request, signal)).then((value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        }, (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    } finally {
      this.bumpRequests(request.sessionId, -1);
      this.lastRequestAt.set(request.sessionId, this.host.now());
      this.pending.finish(request.requestId);
    }
  }

  private async dispatch(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    this.throwIfAborted(signal);
    if (!ACTIONS.has(request.action)) throw new Error(`Unsupported browser action: ${request.action}`);
    if (request.action === "session_closed") return this.closeSession(request.sessionId);
    if (request.action === "wait_end") return this.endWait(request);
    if (request.action === "recover_login") {
      const tab = this.currentTab(request.sessionId);
      if (!tab || !this.host.recoverLogin) return { status: "needs-user" };
      const result = await this.host.recoverLogin(tab.id, signal);
      this.throwIfAborted(signal);
      if (result.tabId !== tab.id) this.rememberAgentTab(request.sessionId, result.tabId);
      return result;
    }
    if (request.action === "wait_begin") return this.beginWait(request);
    if (request.action === "wait_check") return this.checkWait(request, signal);
    if (this.waiting.has(request.sessionId)) throw new Error(WAITING_FOR_USER_ERROR);
    if (request.action === "idle") return this.idle(request.sessionId);
    if ((this.requestDepth.get(request.sessionId) ?? 0) > MAX_ACTIVE_BROWSER_REQUESTS && request.action !== "close_tab" && request.action !== "tabs") {
      throw new Error("Browser is busy. Wait for pending actions before retrying.");
    }
    this.sweepIdle();
    switch (request.action) {
      case "open":
        return this.open(request, signal);
      case "new_tab":
        return this.newTab(request, signal);
      case "switch_tab":
        return this.switchTab(request, signal);
      case "close_tab":
        return this.closeTab(request);
      case "tabs":
        return this.listSessionTabs(request.sessionId);
      case "frames":
        return this.listFrames(request, signal);
      case "snapshot":
        return this.preview.snapshot(request, () => this.snapshot(request, signal));
      case "screenshot":
        return this.screenshot(request, signal);
      case "evaluate_check":
        return this.evaluateCheck(request, signal);
      case "evaluate":
        return this.evaluate(request, signal);
      case "click":
        return this.click(request, signal);
      case "upload":
        return this.upload(request, signal);
      case "type":
        return this.type(request, signal);
      case "press":
        return this.press(request, signal);
      case "scroll":
        return this.scroll(request, signal);
      case "back":
      case "forward":
      case "reload":
        return this.navigateHistory(request, signal);
      default:
        throw new Error(`Unsupported browser action: ${request.action}`);
    }
  }

  private async open(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    if (!request.url) throw new Error("open requires url");
    const url = httpUrl(request.url);
    let tab = this.currentTab(request.sessionId);
    if (!tab) tab = this.createAgentTab(request.sessionId, url);
    this.rememberAgentTab(request.sessionId, tab.id);
    const notice = await this.prepare(tab.id, request.sessionId, signal);
    await this.finishNavigation(tab.id, () => this.host.loadURL(tab.id, url));
    this.frames.invalidateSnapshot(tab.id);
    this.metaOf(tab.id).refsInvalid = false;
    this.throwIfAborted(signal);
    this.publish(request.sessionId);
    const loaded = this.tab(tab.id);
    return {
      action: "open",
      tabId: tab.id,
      url: loaded?.url ?? url,
      title: loaded?.title ?? "",
      text: `Opened ${loaded?.url ?? url}\n${loaded?.title || "Untitled"}\ntabId=${tab.id}${notice ? `\n${notice}` : ""}`,
      ...(notice ? { notice } : {}),
    };
  }

  private async newTab(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    const url = request.url ? httpUrl(request.url) : "about:blank";
    const previous = this.agentTabs.get(request.sessionId);
    const tab = this.createAgentTab(request.sessionId, url);
    if (previous && previous !== tab.id) await this.releaseHold(previous);
    this.rememberAgentTab(request.sessionId, tab.id);
    await this.prepare(tab.id, request.sessionId, signal);
    if (request.url) await this.finishNavigation(tab.id, () => this.host.loadURL(tab.id, url));
    this.throwIfAborted(signal);
    this.publish(request.sessionId);
    const loaded = this.tab(tab.id);
    return {
      action: "new_tab",
      tabId: tab.id,
      url: loaded?.url ?? url,
      title: loaded?.title ?? "",
      text: `Opened tab ${tab.id}\n${loaded?.url ?? url}\ntabId=${tab.id}`,
    };
  }

  private async switchTab(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    const tabs = this.sessionTabs(request.sessionId);
    let target = request.tabId ? this.tab(request.tabId) : undefined;
    if (!target && request.tabIndex !== undefined) target = tabs[Math.floor(request.tabIndex)];
    if (!target || target.sessionId !== request.sessionId || target.closed) {
      throw new Error(request.tabIndex !== undefined
        ? `tabIndex must be between 0 and ${Math.max(0, tabs.length - 1)}`
        : "Browser tab is closed.");
    }
    const owned = resolveOwnedTab({
      sessionId: request.sessionId,
      requestedTabId: target.id,
      tabs: this.host.listTabs(),
      mainWebContentsId: this.host.mainWebContentsId,
    });
    if (!owned.ok) throw new Error(owned.error);
    const previous = this.agentTabs.get(request.sessionId);
    if (previous && previous !== target.id) await this.releaseHold(previous);
    this.rememberAgentTab(request.sessionId, target.id);
    const notice = await this.prepare(target.id, request.sessionId, signal);
    this.publish(request.sessionId);
    const loaded = this.tab(target.id);
    return {
      action: "switch_tab",
      tabId: target.id,
      url: loaded?.url ?? "",
      title: loaded?.title ?? "",
      text: `Switched to ${loaded?.title || "Untitled"}\n${loaded?.url ?? ""}\ntabId=${target.id}${notice ? `\n${notice}` : ""}`,
      ...(notice ? { notice } : {}),
    };
  }

  private async closeTab(request: BrowserAgentRequest): Promise<unknown> {
    const tabs = this.sessionTabs(request.sessionId);
    let target = request.tabId ? this.tab(request.tabId) : undefined;
    if (!target && request.tabIndex !== undefined) target = tabs[Math.floor(request.tabIndex)];
    if (!target) target = this.currentTab(request.sessionId) ?? undefined;
    if (!target || target.sessionId !== request.sessionId) throw new Error("Browser tab is closed.");
    if (target.pinned) throw new Error("This browser tab is pinned. Ask the user to unpin it before closing.");
    const closingId = target.id;
    await this.releaseHold(closingId);
    this.detachQuiet(closingId);
    this.frames.clearTab(closingId);
    const wasCurrent = this.agentTabs.get(request.sessionId) === closingId;
    this.host.closeTab(closingId);
    this.forgetTab(closingId, request.sessionId);
    if (wasCurrent) {
      const remaining = this.sessionTabs(request.sessionId).find((candidate) => candidate.id !== closingId && !candidate.closed);
      if (remaining) this.rememberAgentTab(request.sessionId, remaining.id);
      else this.agentTabs.delete(request.sessionId);
    }
    this.publish(request.sessionId);
    return { action: "close_tab", tabId: this.agentTabs.get(request.sessionId) ?? null, text: `Closed tab ${closingId}` };
  }

  private listSessionTabs(sessionId: string): unknown {
    this.assertSession(sessionId);
    const current = this.agentTabs.get(sessionId);
    const tabs = this.sessionTabs(sessionId).map((tab, index) => ({
      index,
      tabId: tab.id,
      title: tab.title || "Untitled",
      url: tab.url,
      active: tab.id === current,
    }));
    const lines = tabs.map((tab) => `${tab.index}: ${tab.title} — ${tab.url}${tab.active ? " (active)" : ""} tabId=${tab.tabId}`);
    return { action: "tabs", tabs, tabId: current ?? null, text: lines.join("\n") || "No tabs", count: tabs.length };
  }

  private async listFrames(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      const discovered = await this.frames.discoverFrames(tab.id);
      this.throwIfAborted(signal);
      const loaded = this.tab(tab.id) ?? tab;
      const frames = discovered ?? [this.syntheticMainFrame(loaded)];
      const title = loaded.title || "Untitled";
      const url = loaded.url || frames[0]?.url || "";
      return {
        action: "frames",
        tabId: tab.id,
        url,
        title,
        frames,
        count: frames.length,
        text: `${title}\n${url}\n\nFrames:\n${formatFrameList(frames)}`,
      };
    });
  }

  private async snapshot(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      const discovered = await this.frames.discoverFrames(tab.id);
      this.throwIfAborted(signal);
      const meta = this.metaOf(tab.id);
      const notice = meta.reloadedNotice ? RELOAD_NOTICE : undefined;
      const loaded = this.tab(tab.id) ?? tab;

      if (!discovered) {
        if (request.frame) resolveFrameTarget([this.syntheticMainFrame(loaded)], { frame: request.frame });
        const raw = await this.isolated(tab.id, SNAPSHOT_COLLECT_SCRIPT);
        this.throwIfAborted(signal);
        const parsed = parseSnapshot(raw);
        meta.reloadedNotice = false;
        meta.refsInvalid = false;
        const url = loaded.url || parsed.url;
        const title = loaded.title || parsed.title;
        const sensitive = sensitivePageNotice({ url, title, visibleText: parsed.visibleText, passwordField: parsed.passwordField });
        let text = formatSnapshot({ ...parsed, ...(notice === undefined ? {} : { notice }) });
        if (sensitive) text += `\n${sensitive}`;
        return { action: "snapshot", tabId: tab.id, url, title, text, truncated: parsed.truncated, passwordField: parsed.passwordField };
      }

      const collectSection = async (frame: FrameDescriptor, maxNodes: number, useLegacyMainScript: boolean): Promise<FrameSnapshotSection & { visibleFrame: boolean }> => {
        if (frame.id !== "f0" && frame.url.startsWith("chrome-error://")) {
          const reason = "error page";
          frame.inaccessibleReason = reason;
          return { frame, title: "", url: frame.url, nodes: [], truncated: false, passwordField: false, visibleText: "", visibleFrame: false, inaccessibleReason: reason };
        }
        const script = useLegacyMainScript
          ? SNAPSHOT_COLLECT_SCRIPT
          : buildSnapshotCollectScript({ maxNodes, refPrefix: frame.id === "f0" ? "" : `${frame.id}:` });
        try {
          const raw = frame.id === "f0"
            ? await this.isolated(tab.id, script)
            : await this.frames.executeIsolated(tab.id, frame, script);
          this.throwIfAborted(signal);
          const parsed = parseSnapshot(raw);
          return { frame, ...parsed };
        } catch (error) {
          if (signal.aborted) throw error;
          if (frame.id === "f0") throw error;
          const reason = shortFrameError(error);
          frame.inaccessibleReason = reason;
          return { frame, title: "", url: frame.url, nodes: [], truncated: false, passwordField: false, visibleText: "", visibleFrame: false, inaccessibleReason: reason };
        }
      };

      const sections: Array<FrameSnapshotSection & { visibleFrame: boolean }> = [];
      let scopedFrame: FrameDescriptor | undefined;
      let truncated = false;
      let framesTruncated = false;

      if (request.frame) {
        scopedFrame = resolveFrameTarget(discovered, { frame: request.frame }).frame;
        const section = await collectSection(scopedFrame, MAX_SNAPSHOT_NODES, scopedFrame.id === "f0");
        sections.push(section);
        truncated = section.truncated;
      } else if (discovered.length <= 1 && discovered[0]) {
        const section = await collectSection(discovered[0], MAX_SNAPSHOT_NODES, true);
        sections.push(section);
        truncated = section.truncated;
      } else {
        const mainFrame = discovered[0]!;
        const mainSection = await collectSection(mainFrame, MAX_SNAPSHOT_NODES, false);
        sections.push(mainSection);
        truncated = mainSection.truncated;
        let remaining = Math.max(0, MAX_SNAPSHOT_NODES - mainSection.nodes.length);
        const visibleChildren = discovered.filter((candidate) => candidate.id !== "f0" && candidate.visible);
        framesTruncated = visibleChildren.length > MAX_SNAPSHOT_FRAMES - 1;
        for (const child of visibleChildren.slice(0, MAX_SNAPSHOT_FRAMES - 1)) {
          this.throwIfAborted(signal);
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          const section = await collectSection(child, remaining, false);
          sections.push(section);
          remaining = Math.max(0, remaining - section.nodes.length);
          if (section.truncated) truncated = true;
        }
      }

      meta.reloadedNotice = false;
      meta.refsInvalid = false;
      const freshTab = this.tab(tab.id) ?? loaded;
      const url = freshTab.url || sections[0]?.url || "";
      const title = freshTab.title || sections[0]?.title || "";
      const passwordField = sections.some((section) => section.passwordField);
      const visibleText = sections.map((section) => section.visibleText).filter(Boolean).join("\n").slice(0, 4000);
      const sensitiveNotice = sensitivePageNotice({ url, title, visibleText, passwordField });
      const text = formatMultiFrameSnapshot({
        title,
        url,
        frames: discovered,
        sections,
        ...(scopedFrame ? { scopedFrame } : {}),
        truncated,
        framesTruncated,
        passwordField,
        ...(notice !== undefined ? { notice } : {}),
        ...(sensitiveNotice !== undefined ? { sensitiveNotice } : {}),
        ...(discovered.length <= 1 && sections[0]?.visibleFrame ? { mainVisibleFrame: true } : {}),
      });
      return {
        action: "snapshot",
        tabId: tab.id,
        url,
        title,
        text,
        truncated,
        passwordField,
        ...(discovered.length > 1 ? { frames: discovered } : {}),
      };
    });
  }

  private async evaluateCheck(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      if (request.frame) {
        const discovered = await this.frames.discoverFrames(tab.id);
        this.throwIfAborted(signal);
        const frames = discovered ?? [this.syntheticMainFrame(tab)];
        const { frame } = resolveFrameTarget(frames, { frame: request.frame });
        if (frame.id !== "f0") {
          const href = await this.frames.executeIsolated(tab.id, frame, "String(location.href || '')");
          this.throwIfAborted(signal);
          const currentUrl = typeof href === "string" && href ? href : frame.url;
          frame.url = currentUrl;
          const navigationToken = formatFrameNavigationToken(this.host.navigationToken(tab.id), frame);
          return {
            action: "evaluate_check",
            allowed: true,
            url: currentUrl,
            tabId: tab.id,
            frameId: frame.id,
            navigationToken,
          };
        }
      }
      const decision = await this.inspectEvaluateTarget(tab.id);
      this.throwIfAborted(signal);
      const navigationToken = this.host.navigationToken(tab.id);
      return {
        action: "evaluate_check",
        allowed: true,
        url: decision.url,
        tabId: tab.id,
        navigationToken,
      };
    });
  }

  private async evaluate(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    if (request.confirmed !== true) throw new Error(EVALUATE_DISABLED_ERROR);
    if (request.text === undefined || !request.text.trim()) throw new Error("evaluate requires a JavaScript expression in text");
    if (!this.host.executeMain) throw new Error(EVALUATE_DISABLED_ERROR);
    const token = request.navigationToken?.trim() ?? "";
    if (!token) throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
    const expression = request.text;
    const parsedToken = parseFrameNavigationToken(token);
    return this.withOwnedTab(request, signal, async (tab) => {
      let value: unknown;
      if (parsedToken.cdpFrameId) {
        if (navigationTokenTabId(parsedToken.baseToken) !== tab.id || this.host.navigationToken(tab.id) !== parsedToken.baseToken) {
          throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        }
        const discovered = await this.frames.discoverFrames(tab.id);
        this.throwIfAborted(signal);
        const frame = discovered?.find((candidate) => candidate.cdpFrameId === parsedToken.cdpFrameId);
        if (!frame) throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        if (request.frame) {
          const requested = resolveFrameTarget(discovered!, { frame: request.frame }).frame;
          if (requested.cdpFrameId !== frame.cdpFrameId) throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        }
        if (parsedToken.loaderId && frame.loaderId !== parsedToken.loaderId) {
          throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        }
        const liveHref = await this.frames.executeIsolated(tab.id, frame, "String(location.href || '')").catch(() => null);
        this.throwIfAborted(signal);
        const currentFrameUrl = typeof liveHref === "string" && liveHref ? liveHref : frame.url;
        if (parsedToken.frameUrl !== undefined && currentFrameUrl !== parsedToken.frameUrl) {
          throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        }
        value = await this.frames.executeMain(tab.id, frame, expression);
      } else {
        if (request.frame) {
          const lower = request.frame.trim().toLowerCase();
          if (lower !== "main" && lower !== "top" && lower !== "f0") {
            throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
          }
        }
        await this.inspectEvaluateTarget(tab.id);
        this.throwIfAborted(signal);
        if (navigationTokenTabId(token) !== tab.id || this.host.navigationToken(tab.id) !== token) {
          throw new Error(EVALUATE_PAGE_CHANGED_ERROR);
        }
        value = await this.runTabOp(
          tab.id,
          () => this.host.executeMain!(tab.id, expression),
          this.cdpTimeoutMs,
          "Browser tab script timed out",
        );
      }
      this.throwIfAborted(signal);
      const loaded = this.tab(tab.id);
      let text = "undefined";
      if (value !== undefined) {
        try {
          text = JSON.stringify(value, null, 2) ?? "undefined";
        } catch {
          text = String(value);
        }
      }
      return { action: "evaluate", tabId: tab.id, url: loaded?.url ?? "", title: loaded?.title ?? "", text };
    });
  }

  private async beginWait(request: BrowserAgentRequest): Promise<unknown> {
    this.assertSession(request.sessionId);
    const reason = request.reason?.trim();
    if (!reason) throw new Error("wait_for_user requires reason");
    // The wait can outlast an idle sweep. Keep this tab rendering offscreen
    // until the user finishes, even if the previous turn already went idle.
    this.sessionActive.set(request.sessionId, true);
    this.waiting.set(request.sessionId, reason);
    this.waitIds.set(request.sessionId, request.waitId ?? "");
    this.loginWaits.delete(request.sessionId);
    this.interactionWaits.delete(request.sessionId);
    const tabId = this.agentTabs.get(request.sessionId) ?? null;
    if (tabId) {
      this.host.activateSessionTab?.(request.sessionId, tabId);
      this.noteUsed(tabId);
      if (request.purpose === "login") {
        const observation = { tabId, before: null as BrowserLoginState | null, candidateUrl: "", candidateSince: 0, samples: 0 };
        this.loginWaits.set(request.sessionId, observation);
        try { observation.before = await this.observeLogin(tabId); } catch { /* Retry after navigation settles. */ }
      } else if (!this.tab(tabId)?.vaultProtected) {
        await this.interactionWaits.begin(request.sessionId, tabId, request.selector);
      }
    }
    this.publish(request.sessionId);
    return { action: "wait_begin", tabId, waiting: true, reason, text: reason };
  }

  private endWait(request: BrowserAgentRequest): unknown {
    this.assertSession(request.sessionId);
    if (request.waitId && this.waitIds.get(request.sessionId) !== request.waitId) return { waiting: this.waiting.has(request.sessionId) };
    const wasWaiting = this.waiting.delete(request.sessionId);
    this.waitIds.delete(request.sessionId);
    this.loginWaits.delete(request.sessionId);
    this.interactionWaits.delete(request.sessionId);
    const tabId = this.agentTabs.get(request.sessionId) ?? null;
    if (wasWaiting && tabId) {
      this.metaOf(tabId).refsInvalid = true;
      this.frames.invalidateSnapshot(tabId);
    }
    this.publish(request.sessionId);
    return { action: "wait_end", tabId, waiting: false, text: "Browser wait ended. Take a new snapshot before continuing." };
  }

  private async checkWait(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    this.assertSession(request.sessionId);
    if (request.waitId && this.waitIds.get(request.sessionId) !== request.waitId) return { completed: false };
    const observation = this.loginWaits.get(request.sessionId);
    const tab = observation ? this.tab(observation.tabId) : this.currentTab(request.sessionId);
    if (!tab || tab.closed || tab.unloaded || tab.sessionId !== request.sessionId) return { completed: false };
    if (!observation) {
      const completed = !tab.vaultProtected && await this.interactionWaits.check(request.sessionId, tab.id);
      this.throwIfAborted(signal);
      return { completed, verificationRequired: true };
    }
    const after = await this.observeLogin(tab.id);
    this.throwIfAborted(signal);
    if (this.loginWaits.get(request.sessionId) !== observation || observation.tabId !== tab.id) return { completed: false };
    const completed = browserLoginCompleted(observation.before, after);
    if (!observation.before && after) observation.before = after;
    // A route name alone cannot prove that a login form is still present:
    // some SPAs retain /auth after sign-in. Return for snapshot verification.
    const candidate = after?.ready && !after.loginVisible && !after.challenge && !after.failed;
    if (!candidate) { observation.samples = 0; observation.candidateUrl = ""; return { completed: false }; }
    if (!observation.candidateUrl) {
      observation.candidateUrl = after!.url; observation.candidateSince = this.host.now(); observation.samples = 0;
    }
    observation.samples++;
    // Sites without standard avatar/logout markers return control for a fresh
    // snapshot after 1.5 stable seconds, leaving room for IPC/UI within 3 seconds.
    const ready = observation.samples >= 2 && (completed || this.host.now() - observation.candidateSince >= LOGIN_VERIFICATION_DELAY_MS);
    if (ready && tab.vaultProtected && this.host.finishLogin) {
      const replacement = this.host.finishLogin(tab.id, after?.authenticated === true);
      if (this.tab(replacement)?.vaultProtected) return { completed: false };
      this.rememberAgentTab(request.sessionId, replacement);
      observation.tabId = replacement;
    }
    return { completed: ready, verificationRequired: true };
  }

  private async screenshot(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      const image = await this.capture(tab.id);
      this.throwIfAborted(signal);
      if (!image.byteLength) throw new Error("Screenshot was empty.");
      const loaded = this.tab(tab.id);
      return {
        action: "screenshot",
        tabId: tab.id,
        url: loaded?.url ?? "",
        title: loaded?.title ?? "",
        text: `${loaded?.title || "Untitled"}\n${loaded?.url ?? ""}`,
        imageBase64: image.base64,
        byteLength: image.byteLength,
        fullPage: false,
      };
    });
  }

  private async click(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      this.assertRefs(tab.id, request);
      const resolved = await this.resolveActionFrame(tab.id, request);
      this.throwIfAborted(signal);
      const point = resolved.isMain
        ? await this.elementPoint(tab.id, request, resolved.localRef)
        : await this.frameElementPoint(tab.id, resolved.frame, resolved.frames, request, resolved.localRef);
      this.throwIfAborted(signal);
      await this.clickPoint(tab.id, point);
      this.throwIfAborted(signal);
      return this.pageResult(request, tab.id);
    });
  }

  private async clickPoint(tabId: string, point: { x: number; y: number; sessionId?: string }, signal?: AbortSignal): Promise<void> {
    const { x, y, sessionId } = point;
    if (signal) this.throwIfAborted(signal);
    await this.inputCommand(tabId, "Input.dispatchMouseEvent", { x, y, type: "mouseMoved", button: "none", clickCount: 0 }, sessionId);
    if (signal) this.throwIfAborted(signal);
    await this.inputCommand(tabId, "Input.dispatchMouseEvent", { x, y, type: "mousePressed", button: "left", clickCount: 1 }, sessionId);
    if (signal) this.throwIfAborted(signal);
    await this.inputCommand(tabId, "Input.dispatchMouseEvent", { x, y, type: "mouseReleased", button: "left", clickCount: 1 }, sessionId);
  }

  private async upload(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    const { files, ref, selector } = request;
    if (!files?.length || !request.url || (!ref && !selector)) throw new Error("upload requires files, the current page URL, and a ref or selector.");
    const url = httpUrl(request.url);
    return this.withOwnedTab(request, signal, async (tab) => {
      const tabId = tab.id;
      this.assertRefs(tabId, request);
      const resolved = await this.resolveActionFrame(tabId, request);
      this.throwIfAborted(signal);
      if (resolved.isMain) {
        if (tab.url !== url) throw new Error(UPLOAD_PAGE_CHANGED_ERROR);
      } else if (tab.url !== url && resolved.frame.url !== url) {
        throw new Error(UPLOAD_PAGE_CHANGED_ERROR);
      }
      if (this.uploadingTabs.has(tabId)) throw new Error("An upload is already selecting files in this tab.");
      this.throwIfAborted(signal);
      const token = this.host.navigationToken(tabId);
      const assertCurrent = () => {
        this.throwIfAborted(signal);
        if (this.host.navigationToken(tabId) !== token) throw new Error(UPLOAD_PAGE_CHANGED_ERROR);
      };
      const localRef = resolved.localRef;
      const targetScript = resolved.isMain
        ? uploadTargetInvocation({ url, ...(localRef ? { ref: localRef } : {}), ...(selector ? { selector } : {}) })
        : buildFrameUploadTargetScript({ frameUrl: resolved.frame.url, ...(localRef ? { ref: localRef } : {}), ...(selector ? { selector } : {}) });
      const childSessionId = resolved.isMain ? undefined : resolved.frame.cdpSessionId;
      const expectedFrameId = resolved.isMain
        ? this.frames.cachedFrames(tabId).find((frame) => frame.id === "f0")?.cdpFrameId
        : resolved.frame.cdpFrameId;
      const matchesChooser = (event: FileChooserEvent | null | undefined): boolean => {
        if (!event || typeof event !== "object") return false;
        if (childSessionId) {
          if (event.sessionId && event.sessionId !== childSessionId) return false;
          if (!event.sessionId && event.frameId !== expectedFrameId) return false;
        } else if (event.sessionId) {
          return false;
        }
        if (expectedFrameId && event.frameId && event.frameId !== expectedFrameId) {
          return false;
        }
        return true;
      };
      let rootInterceptEnabled = false;
      let childInterceptEnabled = false;
      let forceDetached = false;
      let abortTimer: unknown = null;
      const abortForceDetachMs = Math.min(250, this.cdpTimeoutMs);
      const clearAbortTimer = () => {
        if (abortTimer !== null) {
          this.clearTimer(abortTimer);
          abortTimer = null;
        }
      };
      const forceDetach = () => {
        clearAbortTimer();
        if (forceDetached) return;
        forceDetached = true;
        this.detachQuiet(tabId);
        this.onDebuggerDetach(tabId);
      };
      const onAbort = () => {
        if (forceDetached || abortTimer !== null) return;
        const timer = setTimeout(() => {
          abortTimer = null;
          forceDetach();
        }, abortForceDetachMs);
        const handle = timer as { unref?: () => void };
        handle.unref?.();
        abortTimer = timer;
      };
      this.uploadingTabs.add(tabId);
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await this.command(tabId, "Page.enable", {});
        assertCurrent();
        rootInterceptEnabled = true;
        await this.command(tabId, "Page.setInterceptFileChooserDialog", { enabled: true });
        if (childSessionId) {
          await this.command(tabId, "Page.enable", {}, childSessionId).catch(() => undefined);
          assertCurrent();
          childInterceptEnabled = true;
          await this.command(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }, childSessionId).catch(() => undefined);
        }
        const chooser = await captureFileChooser<FileChooserEvent>(
          accept => this.host.onTabEvent(tabId, "file-chooser-opened", (payload) => {
            const event = payload as FileChooserEvent;
            if (matchesChooser(event)) accept(event);
          }),
          async () => {
            assertCurrent();
            const target = (resolved.isMain
              ? await this.isolated(tabId, targetScript, true)
              : await this.frames.executeIsolated(tabId, resolved.frame, targetScript, true)) as { click?: boolean; error?: string } | null;
            if (target?.error) throw new Error(target.error);
            if (typeof target?.click !== "boolean") throw new Error("Could not inspect the upload control.");
            if (target.click) {
              const point = resolved.isMain
                ? await this.elementPoint(tabId, request, localRef)
                : await this.frameElementPoint(tabId, resolved.frame, resolved.frames, request, localRef);
              assertCurrent();
              await this.clickPoint(tabId, point, signal);
            }
          },
          signal,
        );
        if (!matchesChooser(chooser)) {
          throw new Error(UPLOAD_PAGE_CHANGED_ERROR);
        }
        if (typeof chooser?.backendNodeId !== "number" || chooser.backendNodeId <= 0) {
          throw new Error("The picker has no HTML file input. Target a standard file upload control.");
        }
        if (files.length > 1 && chooser.mode !== "selectMultiple") throw new Error("This upload control accepts one file at a time.");
        assertCurrent();
        const fileSessionId = childSessionId ?? chooser.sessionId;
        await this.command(tabId, "DOM.setFileInputFiles", { backendNodeId: chooser.backendNodeId, files }, fileSessionId);
        return this.pageResult(request, tabId, browserUploadNotice(files.length));
      } finally {
        try {
          if (!forceDetached) {
            let cleanupFailed = false;
            if (childSessionId && childInterceptEnabled) {
              try {
                await this.command(tabId, "Page.setInterceptFileChooserDialog", { enabled: false }, childSessionId);
              } catch {
                cleanupFailed = true;
              }
            }
            if (rootInterceptEnabled && !forceDetached) {
              try {
                await this.command(tabId, "Page.setInterceptFileChooserDialog", { enabled: false });
              } catch {
                cleanupFailed = true;
              }
            }
            if (cleanupFailed && !forceDetached) {
              // Ending the debugger session also resets chooser interception.
              forceDetach();
            }
          }
        } finally {
          clearAbortTimer();
          signal.removeEventListener("abort", onAbort);
          this.uploadingTabs.delete(tabId);
        }
      }
    });
  }

  private async type(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    if (request.text === undefined) throw new Error("type requires text");
    return this.withOwnedTab(request, signal, async (tab) => {
      this.assertRefs(tab.id, request);
      const resolved = await this.resolveActionFrame(tab.id, request);
      this.throwIfAborted(signal);
      let inputSessionId: string | undefined;
      if (resolved.isMain) {
        if (resolved.localRef || request.selector) {
          const focused = await this.isolated(tab.id, focusInvocation({
            ...(resolved.localRef ? { ref: resolved.localRef } : {}),
            ...(request.selector ? { selector: request.selector } : {}),
            forType: true,
          }));
          const result = focused as { ok?: boolean; error?: string; password?: boolean; type?: string; tag?: string } | null;
          if (!result || result.ok === false) throw new Error(result?.error || "Element ref was not found. Take a new snapshot.");
          if (referencedTypeTargetIsFrame(result)) throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
        } else {
          let active: unknown;
          try {
            active = await this.isolated(tab.id, ACTIVE_ELEMENT_PASSWORD_SCRIPT);
          } catch {
            throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
          }
          let focus = unreferencedTypeFocus(active);
          if (focus === "unconfirmed" && active && typeof active === "object" && (active as { reason?: unknown }).reason === "inaccessible-frame") {
            const discovered = await this.frames.discoverFrames(tab.id).catch(() => null);
            if (discovered && discovered.length > 1) {
              active = await this.frames.probeFocusedChildFrame(tab.id, discovered).catch(() => active);
              focus = unreferencedTypeFocus(active);
            }
          }
          if (focus !== "ok" && focus !== "password") throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
        }
      } else {
        if (resolved.localRef || request.selector) {
          await this.frames.scrollAncestorsIntoView(tab.id, resolved.frame, resolved.frames);
          const located = await this.frames.executeIsolated(tab.id, resolved.frame, buildElementCenterScript({
            ...(resolved.localRef ? { ref: resolved.localRef } : {}),
            ...(request.selector ? { selector: request.selector } : {}),
            scrollIntoView: true,
          })) as { ok?: boolean; error?: string; x?: number; y?: number; width?: number; height?: number; tag?: string } | null;
          if (!located || located.ok === false) throw new Error(located?.error || "Element ref was not found. Take a new snapshot.");
          if (referencedTypeTargetIsFrame(located)) throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
          if (!Number.isFinite(located.x) || !Number.isFinite(located.y) || (located.width ?? 1) <= 0 || (located.height ?? 1) <= 0) {
            throw new Error("Element is not visible.");
          }
          // Clicking the projected viewport point transfers Chromium's browser-level focus into an OOPIF.
          const projected = await this.frames.projectPointToViewport(tab.id, resolved.frame, { x: located.x!, y: located.y! }, resolved.frames);
          const clickTarget = this.selectProjectedPoint(tab.id, projected);
          await this.clickPoint(tab.id, clickTarget);
          const focused = await this.frames.executeIsolated(tab.id, resolved.frame, focusInvocation({
            ...(resolved.localRef ? { ref: resolved.localRef } : {}),
            ...(request.selector ? { selector: request.selector } : {}),
            forType: true,
          })) as { ok?: boolean; error?: string; tag?: string } | null;
          if (!focused || focused.ok === false) throw new Error(focused?.error || "Element ref was not found. Take a new snapshot.");
          if (referencedTypeTargetIsFrame(focused)) throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
          inputSessionId = clickTarget.sessionId ?? resolved.frame.cdpSessionId;
        } else {
          let active: unknown;
          try {
            active = await this.frames.executeIsolated(tab.id, resolved.frame, ACTIVE_ELEMENT_PASSWORD_SCRIPT);
          } catch {
            throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
          }
          const focus = unreferencedTypeFocus(active);
          if (focus !== "ok" && focus !== "password") throw new Error(PASSWORD_FOCUS_UNCONFIRMED_ERROR);
          inputSessionId = resolved.frame.cdpSessionId;
        }
      }
      await this.inputCommand(tab.id, "Input.insertText", { text: request.text }, inputSessionId);
      if (request.submit) {
        for (const event of buildKeyDispatchEvents("Enter")) {
          await this.inputCommand(tab.id, "Input.dispatchKeyEvent", eventRecord(event), inputSessionId);
        }
      }
      this.throwIfAborted(signal);
      return this.pageResult(request, tab.id);
    });
  }

  private async press(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      const events = buildKeyDispatchEvents(request.key || "Enter");
      for (const event of events) {
        this.throwIfAborted(signal);
        await this.inputCommand(tab.id, "Input.dispatchKeyEvent", eventRecord(event));
      }
      return this.pageResult(request, tab.id);
    });
  }

  private async scroll(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      this.assertRefs(tab.id, request);
      const resolved = await this.resolveActionFrame(tab.id, request);
      this.throwIfAborted(signal);
      const intoView = Boolean(resolved.localRef || request.selector) && request.deltaY === undefined && request.deltaX === undefined;
      if (!resolved.isMain && intoView) {
        await this.frames.scrollAncestorsIntoView(tab.id, resolved.frame, resolved.frames);
      }
      const script = scrollInvocation({
        ...(resolved.localRef ? { ref: resolved.localRef } : {}),
        ...(request.selector ? { selector: request.selector } : {}),
        ...(request.x !== undefined ? { x: request.x } : {}),
        ...(request.y !== undefined ? { y: request.y } : {}),
        deltaX: request.deltaX ?? 0,
        deltaY: intoView ? 0 : request.deltaY ?? 720,
        intoView,
      });
      const raw = resolved.isMain
        ? await this.isolated(tab.id, script)
        : await this.frames.executeIsolated(tab.id, resolved.frame, script);
      this.throwIfAborted(signal);
      const result = raw as { ok?: boolean; error?: string };
      if (result && result.ok === false) throw new Error(result.error || "Scroll failed.");
      return this.pageResult(request, tab.id);
    });
  }

  private async navigateHistory(request: BrowserAgentRequest, signal: AbortSignal): Promise<unknown> {
    return this.withOwnedTab(request, signal, async (tab) => {
      await this.finishNavigation(tab.id, async () => {
        if (request.action === "back") await this.host.goBack(tab.id);
        else if (request.action === "forward") await this.host.goForward(tab.id);
        else await this.host.reload(tab.id);
      });
      this.frames.invalidateSnapshot(tab.id);
      this.metaOf(tab.id).refsInvalid = true;
      this.metaOf(tab.id).reloadedNotice = true;
      this.throwIfAborted(signal);
      return this.pageResult(request, tab.id, RELOAD_NOTICE);
    });
  }

  private async idle(sessionId: string): Promise<unknown> {
    this.assertSession(sessionId);
    await this.restoreSession(sessionId);
    const tabId = this.agentTabs.get(sessionId);
    return { action: "idle", tabId: tabId ?? null, text: "Agent browser tab restored to the background." };
  }

  private async restoreSession(sessionId: string): Promise<void> {
    this.sessionActive.set(sessionId, false);
    const tabId = this.agentTabs.get(sessionId);
    if (tabId) await this.releaseHold(tabId);
    this.publish(sessionId);
  }

  private bumpRequests(sessionId: string, delta: number): void {
    const next = (this.requestDepth.get(sessionId) ?? 0) + delta;
    if (next <= 0) this.requestDepth.delete(sessionId);
    else this.requestDepth.set(sessionId, next);
  }

  private async closeSession(sessionId: string): Promise<unknown> {
    this.assertSession(sessionId);
    const tabs = this.sessionTabs(sessionId);
    for (const tab of tabs) {
      await this.releaseHold(tab.id);
      this.detachQuiet(tab.id);
      this.frames.clearTab(tab.id);
      this.host.closeTab(tab.id, true);
      this.forgetTab(tab.id, sessionId);
    }
    this.host.forgetSession?.(sessionId);
    this.agentTabs.delete(sessionId);
    this.sessionActive.delete(sessionId);
    this.waiting.delete(sessionId);
    this.waitIds.delete(sessionId);
    this.loginWaits.delete(sessionId);
    this.interactionWaits.delete(sessionId);
    this.publish(sessionId);
    return { action: "session_closed", closed: tabs.length, text: `Closed ${tabs.length} browser tabs for this session.` };
  }

  private async requireTab(request: BrowserAgentRequest, signal: AbortSignal): Promise<BrowserAgentTabState> {
    const agentTabId = this.agentTabs.get(request.sessionId);
    const owned = resolveOwnedTab({
      sessionId: request.sessionId,
      ...(request.tabId ? { requestedTabId: request.tabId } : {}),
      ...(agentTabId ? { agentTabId } : {}),
      tabs: this.host.listTabs(),
      mainWebContentsId: this.host.mainWebContentsId,
    });
    if (!owned.ok) throw new Error(owned.error);
    try {
      await this.prepare(owned.tab.id, request.sessionId, signal);
      this.throwIfAborted(signal);
      const tab = this.tab(owned.tab.id);
      if (!tab || tab.closed) throw new Error("Browser tab is closed.");
      return tab;
    } catch (error) {
      await this.releaseBorrowed(request.sessionId, owned.tab.id).catch(() => undefined);
      throw error;
    }
  }

  private async withOwnedTab<T>(request: BrowserAgentRequest, signal: AbortSignal, run: (tab: BrowserAgentTabState) => Promise<T>): Promise<T> {
    const tab = await this.requireTab(request, signal);
    try {
      return await run(tab);
    } finally {
      await this.releaseBorrowed(request.sessionId, tab.id);
    }
  }

  private async releaseBorrowed(sessionId: string, tabId: string): Promise<void> {
    if (this.agentTabs.get(sessionId) === tabId) return;
    await this.releaseHold(tabId);
  }

  private async prepare(tabId: string, sessionId: string, signal: AbortSignal): Promise<string | undefined> {
    this.throwIfAborted(signal);
    if (this.recovery.active(tabId)) throw new Error("Browser tab is unresponsive. Recovery in progress.");
    this.sessionActive.set(sessionId, true);
    this.noteUsed(tabId);
    const meta = this.metaOf(tabId);
    const tab = this.tab(tabId);
    if (tab?.unloaded) {
      await this.runTabOp(tabId, () => this.host.restoreTab(tabId), this.navigationTimeoutMs, "Navigation timed out after 30 seconds.");
      this.frames.invalidateSnapshot(tabId);
      meta.refsInvalid = true;
      meta.reloadedNotice = true;
      this.metrics.delete(tabId);
      this.presented.delete(tabId);
      this.selfChecked.delete(tabId);
    }
    this.watch(tabId);
    this.ensureDebugger(tabId);
    await this.prepareSurface(tabId);
    this.throwIfAborted(signal);
    return meta.reloadedNotice ? RELOAD_NOTICE : undefined;
  }

  private assertRefs(tabId: string, request: BrowserAgentRequest): void {
    const meta = this.metaOf(tabId);
    if (!meta.refsInvalid) return;
    if (request.ref || request.selector || request.action === "click" || request.action === "type" || request.action === "scroll") {
      throw new Error(REFS_INVALID_ERROR);
    }
  }

  private prepareSurface(tabId: string): Promise<void> {
    const pending = this.surfaceUpdates.get(tabId);
    if (pending) return pending;
    const update = (async () => {
      await this.runTabOp(tabId, () => this.host.ensureReady(tabId), this.navigationTimeoutMs, "Browser tab initialization timed out.");
      // CDP calls yield. Finish one transition before reconciling the latest mode.
      let showing: boolean;
      do {
        showing = this.host.isShowing(tabId);
        if (showing) await this.showNative(tabId);
        else await this.placeOffscreen(tabId);
      } while (showing !== this.host.isShowing(tabId));
    })().finally(() => {
      this.surfaceUpdates.delete(tabId);
    });
    this.surfaceUpdates.set(tabId, update);
    return update;
  }

  private async showNative(tabId: string): Promise<void> {
    const bounds = this.host.panelBounds();
    if (!bounds) return;
    this.host.attach(tabId);
    if (this.host.presentDevice?.(tabId, bounds, this.metrics.has(tabId))) {
      this.metrics.delete(tabId);
      this.presented.add(tabId);
      this.host.setBackgroundThrottling(tabId, true);
      return;
    }
    this.host.setBounds(tabId, bounds);
    if (this.metrics.has(tabId) || !this.presented.has(tabId)) {
      await this.command(tabId, "Emulation.clearDeviceMetricsOverride", {});
      this.metrics.delete(tabId);
      const inner = this.preview.owns(this.tab(tabId)?.sessionId ?? "") ? undefined : await this.isolated(tabId, "innerWidth");
      // Never restore the rectangle captured before the asynchronous CDP calls.
      const current = this.host.panelBounds();
      if (this.host.isShowing(tabId) && current) {
        if (typeof inner === "number" && inner !== current.width) {
          this.host.setBounds(tabId, { ...current, width: current.width + 1 });
        }
        this.host.setBounds(tabId, current);
      }
      this.presented.add(tabId);
    }
    this.host.setBackgroundThrottling(tabId, true);
  }

  private async placeOffscreen(tabId: string): Promise<void> {
    this.presented.delete(tabId);
    this.host.attach(tabId);
    const device = this.host.presentDevice?.(tabId, { ...AGENT_OFFSCREEN_BOUNDS }, this.metrics.has(tabId));
    if (device) this.metrics.delete(tabId);
    else this.host.setBounds(tabId, { ...AGENT_OFFSCREEN_BOUNDS });
    this.host.setBackgroundThrottling(tabId, false);
    if (!device && !this.metrics.has(tabId)) {
      await this.command(tabId, "Emulation.setDeviceMetricsOverride", {
        width: AGENT_VIEWPORT.width,
        height: AGENT_VIEWPORT.height,
        deviceScaleFactor: AGENT_VIEWPORT.deviceScaleFactor,
        mobile: AGENT_VIEWPORT.mobile,
      });
      this.metrics.add(tabId);
    }
    if (!this.selfChecked.has(tabId) && !this.preview.owns(this.tab(tabId)?.sessionId ?? "")) {
      this.selfChecked.add(tabId);
      let visibilityState = "unknown";
      try {
        const value = await this.isolated(tabId, "document.visibilityState");
        visibilityState = typeof value === "string" ? value : "unknown";
      } catch (error) {
        this.host.log.warn("Browser agent offscreen visibility check failed", error);
      }
      let byteLength = 0;
      try {
        const image = await this.capture(tabId);
        byteLength = image.byteLength;
      } catch (error) {
        this.host.log.warn("Browser agent offscreen capture check failed", error);
      }
      this.host.log.info(`[browser-agent] offscreen-selfcheck platform=${this.host.platform} visibilityState=${visibilityState} image=${byteLength}`);
    }
  }

  private async releaseHold(tabId: string): Promise<void> {
    if (this.metrics.has(tabId)) {
      try {
        await this.command(tabId, "Emulation.clearDeviceMetricsOverride", {});
      } catch {
        // The tab may already be gone. Throttling still returns to the default.
      }
      this.metrics.delete(tabId);
    }
    this.presented.delete(tabId);
    try {
      const bounds = this.host.panelBounds();
      if (bounds && this.host.isShowing(tabId)) this.host.presentDevice?.(tabId, bounds, true);
      this.host.setBackgroundThrottling(tabId, true);
    } catch {
      // Closed tabs have no throttling state.
    }
    if (!this.host.isShowing(tabId)) {
      try { this.host.detach(tabId); } catch { /* already detached */ }
    }
  }

  private createAgentTab(sessionId: string, url: string): BrowserAgentTabState {
    this.assertSession(sessionId);
    const open = this.host.listTabs().filter((tab) => tab.sessionId === sessionId && !tab.closed && this.metaOf(tab.id).agentOpened).length;
    assertAgentTabCapacity(open, this.policy().agentLimit);
    const tab = this.host.createTab(sessionId, url);
    const meta = this.metaOf(tab.id);
    meta.agentOpened = true;
    meta.openedInTask = true;
    this.noteUsed(tab.id);
    this.watch(tab.id);
    return tab;
  }

  replaceLoginTab(previous: string, replacement: string): void {
    const ownership = this.meta.get(previous);
    if (ownership?.agentOpened) this.metaOf(replacement).agentOpened = true;
    for (const [sessionId, tabId] of this.agentTabs) {
      if (tabId !== previous) continue;
      this.rememberAgentTab(sessionId, replacement);
      const observation = this.loginWaits.get(sessionId);
      if (observation?.tabId === previous) observation.tabId = replacement;
    }
  }
  private rememberAgentTab(sessionId: string, tabId: string): void {
    if (this.agentTabs.get(sessionId) !== tabId) this.preview.targetChanged(sessionId);
    this.agentTabs.set(sessionId, tabId);
  }

  private currentTab(sessionId: string): BrowserAgentTabState | undefined {
    const id = this.agentTabs.get(sessionId);
    if (!id) return undefined;
    const tab = this.tab(id);
    if (!tab || tab.closed) {
      this.agentTabs.delete(sessionId);
      return undefined;
    }
    return tab;
  }

  private async resolveActionFrame(
    tabId: string,
    request: BrowserAgentRequest,
  ): Promise<
    | { isMain: true; localRef?: string }
    | { isMain: false; frame: FrameDescriptor; frames: readonly FrameDescriptor[]; localRef?: string }
  > {
    const parsed = parseElementRef(request.ref);
    if (!request.frame && !parsed?.frameId) {
      return parsed ? { isMain: true, localRef: parsed.localRef } : { isMain: true };
    }
    const targetInput = {
      ...(request.frame ? { frame: request.frame } : {}),
      ...(request.ref ? { ref: request.ref } : {}),
    };
    if (parsed?.frameId) {
      const cached = this.frames.cachedFrames(tabId);
      if (cached.length === 0) {
        throw new Error(`Frame ${parsed.frameId} from ref ${request.ref} is not available; run snapshot again.`);
      }
      try {
        const resolved = resolveFrameTarget(cached, targetInput);
        if (resolved.frame.id === "f0") {
          return resolved.localRef ? { isMain: true, localRef: resolved.localRef } : { isMain: true };
        }
        return {
          isMain: false,
          frame: resolved.frame,
          frames: cached,
          ...(resolved.localRef ? { localRef: resolved.localRef } : {}),
        };
      } catch (error) {
        if (/conflicts with|matched multiple frames/i.test(error instanceof Error ? error.message : String(error))) {
          throw error;
        }
        throw new Error(`Frame ${parsed.frameId} from ref ${request.ref} is no longer available; run snapshot again.`);
      }
    }
    const discovered = await this.frames.discoverFrames(tabId);
    const frames = discovered ?? [this.syntheticMainFrame(this.tab(tabId))];
    const resolved = resolveFrameTarget(frames, targetInput);
    if (resolved.frame.id === "f0") {
      return resolved.localRef ? { isMain: true, localRef: resolved.localRef } : { isMain: true };
    }
    return {
      isMain: false,
      frame: resolved.frame,
      frames,
      ...(resolved.localRef ? { localRef: resolved.localRef } : {}),
    };
  }

  private syntheticMainFrame(tab?: BrowserAgentTabState): FrameDescriptor {
    const url = tab?.url ?? "";
    return {
      id: "f0",
      cdpFrameId: tab?.id ?? "main",
      depth: 0,
      name: "",
      url,
      origin: deriveFrameOrigin(url),
      crossOrigin: false,
      visible: true,
    };
  }

  private async elementPoint(tabId: string, request: BrowserAgentRequest, localRef = request.ref): Promise<{ x: number; y: number }> {
    if (!localRef && !request.selector) {
      if (request.x !== undefined && request.y !== undefined) return { x: request.x, y: request.y };
      throw new Error("This browser action requires selector or ref.");
    }
    const raw = await this.isolated(tabId, elementCenterInvocation({
      ...(localRef ? { ref: localRef } : {}),
      ...(request.selector ? { selector: request.selector } : {}),
    }));
    const point = raw as { ok?: boolean; error?: string; x?: number; y?: number; width?: number; height?: number };
    if (!point || point.ok === false) throw new Error(point?.error || "Element ref was not found. Take a new snapshot.");
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Element is not visible.");
    if ((point.width ?? 1) <= 0 || (point.height ?? 1) <= 0) throw new Error("Element is not visible.");
    // The DOM reports CSS pixels. Chromium dispatches pointer input in the scaled preview surface.
    const scale = this.host.deviceInputScale?.(tabId) ?? 1;
    return { x: Math.round(point.x! * scale), y: Math.round(point.y! * scale) };
  }

  private async frameElementPoint(
    tabId: string,
    frame: FrameDescriptor,
    frames: readonly FrameDescriptor[],
    request: BrowserAgentRequest,
    localRef?: string,
  ): Promise<{ x: number; y: number; sessionId?: string }> {
    let localPoint: { x: number; y: number };
    if (!localRef && !request.selector) {
      if (request.x !== undefined && request.y !== undefined) {
        localPoint = { x: request.x, y: request.y };
      } else {
        throw new Error("This browser action requires selector or ref.");
      }
    } else {
      await this.frames.scrollAncestorsIntoView(tabId, frame, frames);
      const raw = await this.frames.executeIsolated(tabId, frame, buildElementCenterScript({
        ...(localRef ? { ref: localRef } : {}),
        ...(request.selector ? { selector: request.selector } : {}),
        scrollIntoView: true,
      }));
      const point = raw as { ok?: boolean; error?: string; x?: number; y?: number; width?: number; height?: number } | null;
      if (!point || point.ok === false) throw new Error(point?.error || "Element ref was not found. Take a new snapshot.");
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Element is not visible.");
      if ((point.width ?? 1) <= 0 || (point.height ?? 1) <= 0) throw new Error("Element is not visible.");
      localPoint = { x: point.x!, y: point.y! };
    }
    const projected = await this.frames.projectPointToViewport(tabId, frame, localPoint, frames);
    return this.selectProjectedPoint(tabId, projected);
  }

  private selectProjectedPoint(
    tabId: string,
    projected: { x: number; y: number; sessionPoint?: { sessionId: string; x: number; y: number } },
  ): { x: number; y: number; sessionId?: string } {
    const scale = this.host.deviceInputScale?.(tabId) ?? 1;
    const target = projected.sessionPoint;
    if (target?.sessionId) {
      return {
        x: Math.round(target.x * scale),
        y: Math.round(target.y * scale),
        sessionId: target.sessionId,
      };
    }
    return {
      x: Math.round(projected.x * scale),
      y: Math.round(projected.y * scale),
    };
  }

  private pageResult(request: BrowserAgentRequest, tabId: string, notice?: string): unknown {
    const tab = this.tab(tabId);
    const text = `${tab?.title || "Untitled"}\n${tab?.url ?? ""}${notice ? `\n${notice}` : ""}`;
    return {
      action: request.action,
      tabId,
      url: tab?.url ?? "",
      title: tab?.title ?? "",
      text,
      ...(notice ? { notice } : {}),
    };
  }

  private async inputCommand(tabId: string, method: string, params: Record<string, unknown>, sessionId?: string): Promise<unknown> {
    this.inflight.increment(tabId);
    try {
      return await this.command(tabId, method, params, sessionId);
    } finally {
      this.inflight.decrement(tabId);
    }
  }

  private async command(tabId: string, method: string, params: Record<string, unknown>, sessionId?: string): Promise<unknown> {
    if (this.recovery.active(tabId)) throw new Error("Browser tab is unresponsive. Recovery in progress.");
    const timeout = `CDP command timed out: ${method}`;
    try {
      const value = await this.runTabOp(tabId,
        () => (sessionId ? this.host.debuggerSend(tabId, method, params, sessionId) : this.host.debuggerSend(tabId, method, params)),
        this.cdpTimeoutMs, timeout);
      this.recovery.success(tabId);
      return value;
    } catch (error) {
      if (!this.stopped && error instanceof Error && error.message === timeout && this.tab(tabId)) this.recovery.timeout(tabId);
      throw error;
    }
  }

  private async inspectEvaluateTarget(tabId: string): Promise<{ url: string }> {
    const raw = await this.isolated(tabId, SNAPSHOT_COLLECT_SCRIPT);
    const parsed = parseSnapshot(raw);
    return { url: parsed.url || this.tab(tabId)?.url || "" };
  }

  private isolated(tabId: string, code: string, userGesture?: boolean): Promise<unknown> {
    return this.runTabOp(tabId, () => this.host.executeIsolated(tabId, ISOLATED_WORLD_ID, code, userGesture), this.cdpTimeoutMs, "Browser tab script timed out");
  }

  private async observeLogin(tabId: string): Promise<BrowserLoginState | null> {
    return readBrowserLoginState(await this.runTabOp(tabId,
      () => this.host.executeIsolated(tabId, ISOLATED_WORLD_ID, BROWSER_LOGIN_STATE_SCRIPT),
      500, "Browser login observation timed out"));
  }

  private capture(tabId: string): Promise<{ byteLength: number; base64: string }> {
    return this.runTabOp(tabId, () => this.host.capturePage(tabId, { stayHidden: true, stayAwake: true }), this.cdpTimeoutMs, "Screenshot timed out");
  }

  private async finishNavigation(tabId: string, op: () => Promise<unknown>): Promise<void> {
    try {
      await this.runTabOp(tabId, async () => { await op(); }, this.navigationTimeoutMs, "Navigation timed out after 30 seconds.");
    } catch (error) {
      if (isNonFatalNavigationError(error)) return;
      throw navigationFailure(error);
    }
  }

  private async trackOperation<T>(sessionId: string, op: () => Promise<T>): Promise<T> {
    this.outstanding.set(sessionId, (this.outstanding.get(sessionId) ?? 0) + 1);
    try { return await op(); }
    finally {
      const remaining = (this.outstanding.get(sessionId) ?? 1) - 1;
      if (remaining) this.outstanding.set(sessionId, remaining);
      else this.outstanding.delete(sessionId);
    }
  }

  private runTabOp<T>(tabId: string, op: () => Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
    const id = ++this.commandSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.commands.has(id)) return;
        this.commands.delete(id);
        reject(new Error(timeoutMessage));
      }, timeoutMs);
      const handle = timer as { unref?: () => void };
      handle.unref?.();
      this.commands.set(id, { tabId, timer, reject });
      Promise.resolve()
        .then(() => {
          const tab = this.tab(tabId);
          if (!this.commands.has(id) || !tab || tab.closed) throw new Error("Browser tab is closed.");
          return this.trackOperation(tab.sessionId, op);
        })
        .then((value) => {
          const entry = this.commands.get(id);
          if (!entry) return;
          this.clearTimer(entry.timer);
          this.commands.delete(id);
          resolve(value);
        }, (error: unknown) => {
          const entry = this.commands.get(id);
          if (!entry) return;
          this.clearTimer(entry.timer);
          this.commands.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
  }

  private ensureDebugger(tabId: string): void {
    if (this.host.debuggerIsAttached(tabId)) return;
    try {
      this.host.debuggerAttach(tabId, "1.3");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already attached/i.test(message)) throw error;
    }
  }

  private watch(tabId: string): void {
    if (this.watched.has(tabId)) return;
    this.watched.add(tabId);
    const unsubs = [
      this.host.onTabEvent(tabId, "render-process-gone", () => this.onRendererGone(tabId)),
      this.host.onTabEvent(tabId, "debugger-detach", () => this.onDebuggerDetach(tabId)),
      this.host.onTabEvent(tabId, "destroyed", () => {
        this.recovery.forget(tabId);
        this.onDebuggerDetach(tabId);
      }),
    ];
    this.unsubscribers.set(tabId, unsubs);
  }

  private onRendererGone(tabId: string): void {
    this.recovery.forget(tabId);
    this.rejectTabCommands(tabId, new Error(RENDERER_CRASHED_ERROR));
    this.frames.clearTab(tabId);
    this.metrics.delete(tabId);
    this.presented.delete(tabId);
    const sessionId = this.tab(tabId)?.sessionId;
    if (sessionId && this.agentTabs.get(sessionId) === tabId) this.publish(sessionId);
  }

  private onDebuggerDetach(tabId: string): void {
    this.rejectTabCommands(tabId, new Error("Browser tab is closed."));
    this.frames.clearTab(tabId);
    this.metrics.delete(tabId);
    this.presented.delete(tabId);
  }

  private rejectTabCommands(tabId: string, error: Error): void {
    for (const [id, entry] of this.commands) {
      if (entry.tabId !== tabId) continue;
      this.clearTimer(entry.timer);
      this.commands.delete(id);
      entry.reject(error);
    }
  }

  private detachQuiet(tabId: string): void {
    if (!this.host.debuggerIsAttached(tabId)) return;
    try { this.host.debuggerDetach(tabId); } catch { /* already detached */ }
  }

  private publish(sessionId: string): void {
    this.host.pushActivity({ sessionId, ...this.status(sessionId) });
  }

  private sessionTabs(sessionId: string): BrowserAgentTabState[] {
    return this.host.listTabs().filter((tab) => tab.sessionId === sessionId && !tab.closed);
  }

  private tab(tabId: string): BrowserAgentTabState | undefined {
    return this.host.listTabs().find((tab) => tab.id === tabId);
  }

  private metaOf(tabId: string): TabMeta {
    const existing = this.meta.get(tabId);
    if (existing) return existing;
    const created: TabMeta = { agentOpened: false, refsInvalid: false, reloadedNotice: false };
    this.meta.set(tabId, created);
    return created;
  }

  private assertSession(sessionId: string): void {
    if (!sessionId || sessionId === MANUAL_BROWSER_SESSION_ID) {
      throw new Error("Refusing to control the manual browser session.");
    }
  }

  private throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) throw abortReason(signal, "Browser action aborted");
  }
}

function eventRecord(event: ReturnType<typeof buildKeyDispatchEvents>[number]): Record<string, unknown> {
  return {
    type: event.type,
    key: event.key,
    code: event.code,
    windowsVirtualKeyCode: event.windowsVirtualKeyCode,
    modifiers: event.modifiers,
    ...(event.text !== undefined ? { text: event.text } : {}),
  };
}

function parseSnapshot(raw: unknown): { title: string; url: string; nodes: SnapshotNode[]; truncated: boolean; passwordField: boolean; visibleText: string; visibleFrame: boolean } {
  const value = raw as {
    title?: unknown;
    url?: unknown;
    nodes?: unknown;
    truncated?: unknown;
    passwordField?: unknown;
    visibleText?: unknown;
    visibleFrame?: unknown;
  } | null;
  if (!value || typeof value !== "object" || !Array.isArray(value.nodes)) throw new Error("Snapshot failed.");
  const nodes: SnapshotNode[] = [];
  for (const node of value.nodes) {
    if (!node || typeof node !== "object") continue;
    const candidate = node as SnapshotNode;
    if (typeof candidate.ref !== "string") continue;
    nodes.push({
      ref: candidate.ref,
      tag: typeof candidate.tag === "string" ? candidate.tag : "element",
      role: typeof candidate.role === "string" ? candidate.role : "",
      ...(typeof candidate.type === "string" ? { type: candidate.type } : {}),
      ...(typeof candidate.name === "string" ? { name: candidate.name } : {}),
      ...(candidate.password === true || candidate.type === "password" ? { password: true } : {}),
    });
  }
  return {
    title: typeof value.title === "string" ? value.title : "",
    url: typeof value.url === "string" ? value.url : "",
    nodes,
    truncated: value.truncated === true,
    passwordField: value.passwordField === true,
    visibleFrame: value.visibleFrame === true,
    visibleText: typeof value.visibleText === "string" ? value.visibleText.slice(0, 4000) : "",
  };
}

function shortFrameError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = message.replace(/\s+/g, " ").trim();
  if (!cleaned) return "unreadable";
  if (cleaned === FRAME_DETACHED_ERROR) return "detached";
  return cleaned.slice(0, 140);
}

function normalizeRequest(message: unknown): BrowserAgentRequest | null {
  if (!message || typeof message !== "object") return null;
  const candidate = message as Record<string, unknown>;
  if (candidate.type !== undefined && candidate.type !== "pi-desktop:browser-agent-request") return null;
  if (typeof candidate.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(candidate.requestId)) return null;
  if (typeof candidate.sessionId !== "string" || !candidate.sessionId.trim() || candidate.sessionId.length > 512) return null;
  if (typeof candidate.action !== "string" || !ACTIONS.has(candidate.action)) return null;
  const request: BrowserAgentRequest = { requestId: candidate.requestId, sessionId: candidate.sessionId.trim(), action: candidate.action };
  const tabId = limited(candidate.tabId, 128);
  const frame = limited(candidate.frame, 512);
  const url = limited(candidate.url, 16_384);
  const selector = limited(candidate.selector, 2_000);
  const ref = safeBrowserRef(typeof candidate.ref === "string" ? candidate.ref : undefined);
  const text = typeof candidate.text === "string" ? candidate.text : undefined;
  if (text !== undefined && text.length > 100_000) throw new Error("Browser argument is too long.");
  const key = limited(candidate.key, 64);
  if (tabId) request.tabId = tabId;
  if (frame) request.frame = frame;
  if (url) request.url = url;
  if (selector) request.selector = selector;
  if (ref) request.ref = ref;
  if (request.action === "upload") {
    const files = candidate.files;
    if (!Array.isArray(files) || files.length === 0 || !files.every(file => typeof file === "string" && isAbsolute(file) && !file.includes("\0"))) {
      throw new Error("upload requires absolute local file paths.");
    }
    request.files = files;
  }
  if (text !== undefined) request.text = text;
  if (key) request.key = key;
  if (candidate.submit === true) request.submit = true;
  if (typeof candidate.deltaX === "number" && Number.isFinite(candidate.deltaX)) request.deltaX = candidate.deltaX;
  if (typeof candidate.deltaY === "number" && Number.isFinite(candidate.deltaY)) request.deltaY = candidate.deltaY;
  if (typeof candidate.x === "number" && Number.isFinite(candidate.x)) request.x = candidate.x;
  if (typeof candidate.y === "number" && Number.isFinite(candidate.y)) request.y = candidate.y;
  if (typeof candidate.tabIndex === "number" && Number.isFinite(candidate.tabIndex)) request.tabIndex = candidate.tabIndex;
  if (candidate.fullPage === true) request.fullPage = true;
  const reason = limited(typeof candidate.reason === "string" ? candidate.reason : undefined, 2000);
  if (reason) request.reason = reason;
  if (candidate.purpose === "login" || candidate.purpose === "confirmation") request.purpose = candidate.purpose;
  const waitId = limited(candidate.waitId, 256);
  if (waitId) request.waitId = waitId;
  if (candidate.confirmed === true) request.confirmed = true;
  if (request.action === "idle" && candidate.taskFinished === true) request.taskFinished = true;
  const navigationToken = limited(typeof candidate.navigationToken === "string" ? candidate.navigationToken : undefined, 20_000);
  if (navigationToken) request.navigationToken = navigationToken;
  return request;
}

export function createBrowserAgentControl(host: BrowserAgentHost, options?: BrowserAgentControlOptions): BrowserAgentControl {
  return new BrowserAgentControl(host, options);
}
