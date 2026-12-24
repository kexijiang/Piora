import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { callDesktopAgentBrowser, type DesktopAgentCall } from "../desktop-browser-agent.ts";
import { readLaboratorySettings } from "../laboratory-settings.ts";
import { getActivePromptRun, promptBrowserPreview, type PromptRunIdentity } from "../prompt-run-registry.ts";
import type { BrowserPreviewState, BrowserPreviewTarget, PreviewSize } from "./preview-contract.ts";
import { PlaywrightPreview, type PreviewPage } from "./preview-playwright.ts";

type Owner = "draining" | "human" | "rechecking" | "stopped";
type Call = { action: string; tabId?: string; frame?: string };
type Result = { details?: unknown };
const CHANGED = "The user took over this page. This action was NOT executed. Take a fresh snapshot of the current tab before proceeding. Do not replay submissions.";
const MAX_HANDOFF_MS = 15 * 60_000;
const ACTIVE_MS = 3000;
const FRAME_TTL_MS = 10_000;

function previewEnabled() {
  try { return readLaboratorySettings().browserPreviewEnabled; }
  catch { return false; }
}

function waitForRelease(done: Promise<void>, signal?: AbortSignal) {
  if (!signal) return done;
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(new Error("Browser action aborted"));
    signal.addEventListener("abort", abort, { once: true });
    void done.then(() => { signal.removeEventListener("abort", abort); resolve(); });
  });
}

/** Owned by a PromptRun, not a chat renderer. The SDK and Next can load different module instances. */
export class BrowserPreviewRun {
  private previewId: string = randomUUID();
  private turn?: string;
  private calls = new Set<string>();
  private callId = "";
  private action = "";
  private backend: BrowserPreviewState["backend"] = "playwright";
  private tabId?: string;
  private page?: PreviewPage;
  private version = 0;
  private changedAt = 0;
  private executing = false;
  private owner?: Owner;
  private lease?: string;
  private block?: { done: Promise<void>; release: () => void; timer: ReturnType<typeof setTimeout> };
  private mustObserve = false;
  private disposed = false;
  private inFlight?: { key: string; promise: Promise<Buffer | null> };
  private lastCapture = 0;
  private readonly web: PlaywrightPreview;

  constructor(private readonly run: PromptRunIdentity, page: () => Page | undefined,
    private readonly bridge: (input: DesktopAgentCall) => Promise<unknown> = callDesktopAgentBrowser) {
    this.web = new PlaywrightPreview(page);
  }

  private current() {
    return !this.disposed && getActivePromptRun(this.run.sessionId)?.runId === this.run.runId;
  }

  private desktop(action: string, data: Partial<DesktopAgentCall> = {}) {
    return this.bridge({ sessionId: this.run.sessionId, previewId: this.previewId,
      tabId: this.tabId, action, ...data });
  }

  private clearLease() {
    if (this.block) {
      clearTimeout(this.block.timer);
      this.block.release();
      this.block = undefined;
    }
    this.lease = undefined;
  }

  private retireDesktop() {
    if (this.backend === "desktop") {
      return this.desktop("preview_cancel", { signal: AbortSignal.timeout(2000) }).then(() => {}, () => {});
    }
  }

  private cancel() {
    this.version++;
    this.page = undefined;
    this.owner = "stopped";
    this.clearLease();
    return this.retireDesktop();
  }

  dispose() {
    this.disposed = true;
    this.web.dispose();
    return this.cancel();
  }

  get withheld() {
    return !!this.owner || this.action === "wait_for_user" || this.mustObserve;
  }

  /** Only invoked by the first-party browser tool, after its ordinary permission checks. */
  async execute<T extends Result>(turn: string, toolCallId: string, params: Call, signal: AbortSignal | undefined,
    perform: (requiredDesktopTab?: string) => Promise<T>, skipped?: (message: string) => T): Promise<T> {
    if (this.block) {
      await waitForRelease(this.block.done, signal);
      // Discard queued work, even if it looked harmless before the user changed the page.
      if (skipped && this.current() && this.mustObserve && !signal?.aborted) return skipped(CHANGED);
      throw new Error(CHANGED);
    }
    if (!this.current() || this.owner === "stopped") throw new Error("Browser control has ended.");
    if (this.mustObserve && (params.action !== "snapshot" || params.frame || (params.tabId && params.tabId !== this.tabId))) {
      if (skipped) return skipped(CHANGED);
      throw new Error(CHANGED);
    }
    if (this.executing) throw new Error("A browser operation is already running in this session.");
    const requiredTab = this.mustObserve ? this.tabId : undefined;
    if (this.mustObserve && !requiredTab) throw new Error(CHANGED);
    if (this.turn !== turn && !requiredTab) {
      void this.retireDesktop();
      this.turn = turn;
      this.calls.clear();
      this.previewId = randomUUID();
    }
    this.version++;
    this.executing = true;
    this.callId = toolCallId;
    this.action = params.action;
    this.page = undefined;
    this.changedAt = Date.now();
    if (params.action !== "wait_for_user") this.calls.add(toolCallId);
    let ok = false;
    try {
      const result = await perform(requiredTab);
      const details = result.details as { backend?: string; tabId?: string } | undefined;
      const actual = details?.backend;
      if (requiredTab && (!this.current() || actual !== "desktop" || details?.tabId !== requiredTab)) throw new Error(CHANGED);
      if (!this.current()) return result;
      if (actual !== "desktop" && actual !== "playwright") return result;
      if (requiredTab && this.turn !== turn) {
        void this.retireDesktop();
        this.turn = turn;
        this.calls = new Set([toolCallId]);
        this.previewId = randomUUID();
      } else if (this.backend === "desktop" && actual !== this.backend) {
        void this.retireDesktop();
        this.previewId = randomUUID();
      }
      this.backend = actual;
      this.tabId = actual === "desktop" ? details?.tabId ?? params.tabId : undefined;
      if (actual === "playwright") this.web.bind();
      else this.web.dispose();
      if (this.mustObserve && actual === "desktop" && params.action === "snapshot") this.mustObserve = false;
      ok = true;
      if (params.action === "wait_for_user" || !previewEnabled()) return result;
      return { ...result, details: { ...details, browserPreview: { v: 1, action: params.action } } };
    } finally {
      this.executing = false;
      this.version++;
      this.changedAt = Date.now();
      if (!ok) this.action = "failed";
    }
  }

  async state(): Promise<BrowserPreviewState | null> {
    if (!this.current() || !this.calls.size) return null;
    if (!this.owner && !previewEnabled()) return null;
    const version = this.version;
    const base: BrowserPreviewState = {
      runId: this.run.runId, previewId: this.previewId, callIds: [...this.calls],
      toolCallId: this.callId, backend: this.backend, action: this.action, steps: this.calls.size,
      phase: this.owner ?? "starting", canPreview: false, canTakeOver: false, showing: false,
    };
    if (this.owner && this.owner !== "human") return base;
    if (this.action === "wait_for_user") return { ...base, phase: "private" };
    if (this.executing || this.mustObserve) return { ...base, phase: this.mustObserve ? "rechecking" : "starting" };
    if (this.action === "failed" || this.action === "close") return { ...base, phase: "closed" };
    const page = this.backend === "desktop"
      ? await this.desktop("preview_state", { signal: AbortSignal.timeout(2500) }) as PreviewPage | null
      : await this.web.inspect();
    if (!this.current() || version !== this.version) return null;
    this.page = page ?? undefined;
    if (this.owner === "human") {
      if (!page?.controlled || page.leaseId !== this.lease) {
        this.cancel();
        return { ...base, phase: "stopped" };
      }
      return { ...base, showing: !!page.showing, pageToken: page.pageToken };
    }
    if (!page) return { ...base, phase: "closed" };
    if (page.protected) return { ...base, phase: "private" };
    if (page.tabId) this.tabId = page.tabId;
    const age = Date.now() - this.changedAt;
    return { ...base, host: page.host, pageToken: page.pageToken, showing: !!page.showing,
      frameRemainingMs: Math.max(0, FRAME_TTL_MS - age),
      canPreview: !page.showing && age < FRAME_TTL_MS, canTakeOver: this.backend === "desktop" && !!page.canTakeOver,
      phase: age < ACTIVE_MS ? "active" : "idle" };
  }

  private matches(expected: BrowserPreviewTarget) {
    return this.current() && expected.runId === this.run.runId && expected.previewId === this.previewId
      && expected.toolCallId === this.callId && !!expected.pageToken && this.page?.pageToken === expected.pageToken;
  }

  async frame(expected: BrowserPreviewTarget, size: PreviewSize) {
    if (!this.matches(expected) || !previewEnabled() || this.executing || this.withheld || this.page?.protected || this.page?.showing
      || Date.now() - this.changedAt >= FRAME_TTL_MS) return null;
    const version = this.version;
    const key = JSON.stringify([version, expected.pageToken, size]);
    if (this.inFlight) return this.inFlight.key === key ? this.inFlight.promise : null;
    if (Date.now() - this.lastCapture < (size === "card" ? 400 : 200)) return null;
    this.lastCapture = Date.now();
    const capture = async () => {
      let bytes: Buffer | null;
      if (this.backend === "desktop") {
        const frame = await this.desktop("preview_frame", { pageToken: expected.pageToken, size,
          signal: AbortSignal.timeout(3500) }) as { base64: string } | null;
        bytes = frame?.base64 ? Buffer.from(frame.base64, "base64") : null;
      } else bytes = await this.web.frame(expected.pageToken, size);
      if (!this.matches(expected) || !previewEnabled() || version !== this.version || this.withheld || this.page?.protected
        || this.page?.showing || Date.now() - this.changedAt >= FRAME_TTL_MS) return null;
      return bytes && bytes.length <= 2 * 1024 * 1024 ? bytes : null;
    };
    const promise = capture();
    this.inFlight = { key, promise };
    try { return await promise; } finally { this.inFlight = undefined; }
  }

  async control(action: "take" | "return", expected: BrowserPreviewTarget) {
    if (!this.matches(expected) || this.backend !== "desktop" || this.executing) return false;
    if (action === "return") {
      if (!this.lease || this.owner !== "human") return false;
      this.owner = "rechecking";
      this.version++;
      try {
        const result = await this.desktop("preview_return", { leaseId: this.lease, signal: AbortSignal.timeout(6000) }) as { ok?: boolean };
        if (!result?.ok || !this.current() || !this.lease) return false;
        this.mustObserve = true;
        this.page = undefined;
        this.owner = undefined;
        this.clearLease();
        return true;
      } finally {
        if (this.owner === "rechecking") this.owner = "human";
      }
    }
    if (this.owner || !previewEnabled() || !this.page?.canTakeOver || this.page.protected) return false;
    this.version++;
    this.owner = "draining";
    let release!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; });
    const timer = setTimeout(() => this.cancel(), MAX_HANDOFF_MS);
    timer.unref?.();
    this.block = { done, release, timer };
    try {
      const result = await this.desktop("preview_take", { pageToken: expected.pageToken,
        signal: AbortSignal.timeout(12_000) }) as { leaseId: string; tabId: string };
      if (!result?.leaseId || result.tabId !== this.tabId || !this.current() || !this.block) return false;
      this.owner = "human";
      this.lease = result.leaseId;
      this.page = undefined;
      return true;
    } finally {
      if (this.owner === "draining") this.cancel();
    }
  }
}

export function withBrowserPreview<T extends Result>(input: {
  sessionId: string; turn: string; toolCallId: string; params: Call; signal?: AbortSignal;
  page: () => Page | undefined;
}, perform: (requiredDesktopTab?: string) => Promise<T>, skipped?: (message: string) => T): Promise<T> {
  // Preserve any existing handoff fence until the user has returned control
  // and the original page has been checked, even if the option was switched off.
  const preview = promptBrowserPreview(input.sessionId)
    ?? (previewEnabled() ? promptBrowserPreview(input.sessionId, run => new BrowserPreviewRun(run, input.page)) : undefined);
  return preview ? preview.execute(input.turn, input.toolCallId, input.params, input.signal, perform, skipped) : perform();
}
