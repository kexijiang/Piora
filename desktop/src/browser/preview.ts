import { randomUUID } from "node:crypto";
import type { BrowserAgentHost, BrowserAgentTabState } from "../browser-agent-control.js";
import { ISOLATED_WORLD_ID, MANUAL_BROWSER_SESSION_ID, REFS_INVALID_ERROR, sensitivePageNotice } from "../browser-agent-logic.js";
import { BROWSER_LOGIN_STATE_SCRIPT } from "../browser-login.js";

// Only a boolean leaves the isolated world. Do not copy DOM values, titles, or URLs
// into the preview RPC. Unknown or inaccessible child documents fail closed.
export const PREVIEW_SAFE_SCRIPT = String.raw`(() => {
  const login = ${BROWSER_LOGIN_STATE_SCRIPT};
  if (!login.ready || login.loginVisible || login.challenge || login.loginStage || login.failed) return false;
  const documents = [document];
  for (const doc of documents) {
    if (doc.readyState === "loading" || doc.querySelector([
      'input[type="password"]', '[autocomplete*="one-time-code" i]', '[autocomplete*="cc-" i]',
      'input[autocomplete*="password" i]', 'input[name*="captcha" i]', 'input[name*="otp" i]',
      'input[name*="verification" i]', 'input[name*="password" i]', '[data-sitekey]',
      'iframe[src*="captcha" i]', 'iframe[src*="payment" i]', 'iframe[src*="challenge" i]'
    ].join(','))) return false;
    for (const frame of doc.querySelectorAll("iframe, frame")) {
      if (!frame.getClientRects().length) continue;
      const child = frame.contentDocument;
      if (!child || documents.length >= 20) return false;
      documents.push(child);
    }
  }
  return true;
})()`;

interface PreviewRequest {
  action: string;
  sessionId: string;
  requestId: string;
  previewId: string;
  tabId?: string;
  pageToken?: string;
  leaseId?: string;
  size?: "card" | "expanded";
}

type PreviewIdentity = Pick<PreviewRequest, "sessionId" | "previewId" | "tabId">;
const actions = new Set(["preview_state", "preview_frame", "preview_take", "preview_return", "preview_cancel"]);
export function isPreviewRequest(value: unknown): value is PreviewRequest {
  if (!value || typeof value !== "object") return false;
  const input = value as Record<string, unknown>;
  const validId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 512 && !/\s/.test(id);
  return input.type === "pi-desktop:browser-agent-request"
    && typeof input.requestId === "string" && /^[a-f0-9-]{36}$/.test(input.requestId)
    && typeof input.action === "string" && actions.has(input.action)
    && validId(input.sessionId) && input.sessionId !== MANUAL_BROWSER_SESSION_ID
    && validId(input.previewId)
    && [input.tabId, input.pageToken, input.leaseId].every(id => id === undefined || validId(id))
    && (input.size === undefined || input.size === "card" || input.size === "expanded");
}

interface Lease {
  requestId: string;
  id: string;
  phase: "draining" | "human" | "returning";
}

interface Binding {
  previewId: string;
  tabId: string;
  contentsId: number;
  navigation: string;
  token: string;
  allowed: boolean;
  recheck?: boolean;
  observing?: boolean;
  lease?: Lease;
  capture?: Promise<{ base64: string } | null>;
}

interface Control {
  target(sessionId: string): BrowserAgentTabState | undefined;
  waiting(sessionId: string): boolean;
  invalidate(tabId: string): void;
  busy(sessionId: string): boolean;
}

const CHANGED = "Browser preview target changed.";
const BUSY = "Browser is under manual control or changing control.";
const UNSAFE = "Browser page is private or not ready.";

async function bounded<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Browser preview timed out.")), ms);
      timer.unref();
    })]);
  } finally { clearTimeout(timer); }
}

/** Main-process, session-scoped ownership. Never creates or restores a tab. */
export class BrowserPreview {
  private readonly bindings = new Map<string, Binding>();
  private readonly cancelled = new Set<string>();
  constructor(private readonly host: BrowserAgentHost, private readonly control: Control) {}

  owns(sessionId: string): boolean {
    const binding = this.bindings.get(sessionId);
    return Boolean(binding?.lease || binding?.recheck);
  }

  transitioning(sessionId: string, tabId: string): boolean {
    const entry = this.bindings.get(sessionId);
    return entry?.tabId === tabId && Boolean(entry.recheck || (entry.lease && entry.lease.phase !== "human"));
  }

  assertAvailable(sessionId: string, action: string): void {
    const binding = this.bindings.get(sessionId);
    if (binding?.lease) throw new Error(BUSY);
    if (binding?.recheck && action !== "snapshot") throw new Error(REFS_INVALID_ERROR);
  }

  /** Never return a post-handoff snapshot from a different tab, renderer or navigation. */
  async snapshot<T>(request: { sessionId: string; tabId?: string; frame?: string }, read: () => Promise<T>): Promise<T> {
    const binding = this.bindings.get(request.sessionId);
    if (!binding?.recheck) return read();
    const identity = { ...request, previewId: binding.previewId };
    if (binding.observing || request.frame || !this.current(identity, binding)) throw new Error(CHANGED);
    binding.observing = true;
    try {
      if (!await this.safe(identity, binding)) throw new Error(UNSAFE);
      const result = await read();
      if (!binding.recheck || !await this.safe(identity, binding)) throw new Error(CHANGED);
      binding.recheck = false;
      this.host.previewVisibilityChanged?.(binding.tabId);
      return result;
    } catch (error) {
      if (this.bindings.get(request.sessionId) === binding) this.control.invalidate(binding.tabId);
      throw error;
    } finally { delete binding.observing; }
  }

  // Switching A -> B -> A must not revalidate A's earlier token.
  targetChanged(sessionId: string): void {
    const binding = this.bindings.get(sessionId);
    if (binding && !this.owns(sessionId)) this.bindings.delete(sessionId);
  }

  clear(sessionId: string, previewId?: string): void {
    const binding = this.bindings.get(sessionId);
    const retired = previewId ?? binding?.previewId;
    if (retired) {
      this.cancelled.add(JSON.stringify([sessionId, retired]));
      if (this.cancelled.size > 512) this.cancelled.delete(this.cancelled.values().next().value!);
    }
    if (!binding || (previewId && binding.previewId !== previewId)) return;
    this.bindings.delete(sessionId);
    if (binding.lease || binding.recheck) {
      this.control.invalidate(binding.tabId);
      this.host.previewVisibilityChanged?.(binding.tabId);
    }
  }

  cancel(requestId: string): void {
    for (const binding of this.bindings.values()) {
      if (binding.lease?.requestId !== requestId || binding.lease.phase === "human") continue;
      if (binding.lease.phase === "returning") binding.lease.phase = "human";
      else delete binding.lease;
      this.host.previewVisibilityChanged?.(binding.tabId);
      return;
    }
  }

  reset(): void {
    for (const id of this.bindings.keys()) this.clear(id);
  }

  private target(request: Pick<PreviewRequest, "sessionId" | "tabId">): BrowserAgentTabState | undefined {
    const tab = this.control.target(request.sessionId);
    if (!tab || tab.closed || tab.unloaded || tab.webContentsId < 0 || tab.webContentsId === this.host.mainWebContentsId
      || tab.sessionId !== request.sessionId || (request.tabId && request.tabId !== tab.id)) return;
    return tab;
  }

  private current(request: PreviewIdentity, binding: Binding): boolean {
    const tab = this.target(request);
    return this.bindings.get(request.sessionId) === binding && binding.previewId === request.previewId
      && tab?.id === binding.tabId && tab.webContentsId === binding.contentsId
      && this.host.navigationToken(tab.id) === binding.navigation;
  }

  private permitted(request: PreviewIdentity, binding: Binding): boolean {
    const tab = this.target(request);
    if (!tab || !this.current(request, binding) || tab.vaultProtected || this.control.waiting(request.sessionId)
      || !this.host.previewReady?.(tab.id) || sensitivePageNotice(tab)) return false;
    try {
      const url = new URL(tab.url);
      return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
        && !/(?:^|[./_-])(?:auth|oauth2?|sso|mfa|challenge|password|pay)(?:$|[./_-])/i.test(url.hostname + url.pathname + "/" + url.hash.slice(1));
    } catch { return false; }
  }

  private async safe(request: PreviewIdentity, binding: Binding): Promise<boolean> {
    try {
      if (!this.permitted(request, binding)) return false;
      const ok = await bounded(this.host.executeIsolated(binding.tabId, ISOLATED_WORLD_ID, PREVIEW_SAFE_SCRIPT), 750);
      return ok === true && this.permitted(request, binding);
    } catch { return false; }
  }

  async handle(request: PreviewRequest): Promise<unknown> {
    const { sessionId, previewId, action } = request;
    if (action === "preview_cancel") {
      this.clear(sessionId, previewId);
      return { ok: true };
    }
    const tab = this.target(request);
    const read = action === "preview_state" || action === "preview_frame";
    if (!tab || this.cancelled.has(JSON.stringify([sessionId, previewId]))) {
      if (read) return null;
      throw new Error(CHANGED);
    }
    let binding = this.bindings.get(sessionId);
    if (binding?.recheck) {
      if (read) return null;
      throw new Error(BUSY);
    }
    if (action === "preview_state") {
      if (binding?.lease) {
        if (binding.previewId !== previewId || binding.tabId !== tab.id || binding.contentsId !== tab.webContentsId) return null;
        const controlled = binding.lease.phase === "human";
        return { tabId: tab.id, pageToken: binding.token, protected: true, controlled, canTakeOver: false,
          showing: this.host.isShowing(tab.id), ...(controlled ? { leaseId: binding.lease.id } : {}) };
      }
      if (!binding || !this.current(request, binding)) {
        if (binding && binding.previewId !== previewId) this.clear(sessionId);
        binding = { previewId, tabId: tab.id, contentsId: tab.webContentsId,
          navigation: this.host.navigationToken(tab.id), token: randomUUID(), allowed: false };
        this.bindings.set(sessionId, binding);
      }
      const token = binding.token;
      const safe = await this.safe(request, binding);
      if (!this.current(request, binding) || token !== binding.token || binding.lease) return null;
      if (safe !== binding.allowed) binding.token = randomUUID();
      binding.allowed = safe;
      return { tabId: tab.id, pageToken: binding.token, protected: !safe, showing: this.host.isShowing(tab.id),
        canTakeOver: safe, controlled: false, ...(safe ? { host: new URL(tab.url).hostname } : {}) };
    }
    if (!binding || binding.previewId !== previewId || binding.tabId !== tab.id || binding.contentsId !== tab.webContentsId) {
      if (read) return null;
      throw new Error(CHANGED);
    }
    if (action === "preview_return") return this.giveBack(request, binding);
    if (!binding.allowed || request.pageToken !== binding.token || !this.current(request, binding)) {
      if (read) return null;
      throw new Error(CHANGED);
    }
    if (action === "preview_take") return this.take(request, binding);
    if (binding.lease || binding.capture) return null;
    // A timeout does not stop Chromium. Keep the slot until the real capture ends.
    const target = binding;
    target.capture = this.frame(request, target).finally(() => { delete target.capture; });
    return bounded(target.capture, 2500).catch(() => null);
  }

  private async frame(request: PreviewRequest, binding: Binding) {
    const valid = async () => {
      if (binding.lease || binding.token !== request.pageToken) return false;
      const safe = await this.safe(request, binding);
      if (binding.lease || binding.token !== request.pageToken || !this.current(request, binding)) return false;
      if (!safe) {
        binding.allowed = false;
        binding.token = randomUUID();
      }
      return safe;
    };
    if (!await valid()) return null;
    const base64 = await this.host.capturePreview?.(binding.tabId, request.size ?? "card");
    return base64 && await valid() ? { base64 } : null;
  }

  private async take(request: PreviewRequest, binding: Binding) {
    if (binding.lease) throw new Error(BUSY);
    const lease: Lease = { phase: "draining", requestId: request.requestId, id: randomUUID() };
    binding.lease = lease;
    try {
      this.host.previewVisibilityChanged?.(binding.tabId);
      const deadline = Date.now() + 10_000;
      while (this.control.busy(request.sessionId) || binding.capture) {
        if (Date.now() >= deadline || !this.current(request, binding) || binding.lease !== lease) throw new Error(BUSY);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (!await this.safe(request, binding)) throw new Error(UNSAFE);
      if (binding.lease !== lease || !this.current(request, binding)) throw new Error(CHANGED);
      this.control.invalidate(binding.tabId);
      binding.token = randomUUID();
      binding.allowed = false;
      lease.phase = "human";
      this.host.activateSessionTab?.(request.sessionId, binding.tabId);
      return { leaseId: lease.id, tabId: binding.tabId };
    } catch (error) {
      if (binding.lease === lease) delete binding.lease;
      throw error;
    } finally { this.host.previewVisibilityChanged?.(binding.tabId); }
  }

  private async giveBack(request: PreviewRequest, binding: Binding) {
    const lease = binding.lease;
    if (!lease || lease.phase !== "human" || lease.id !== request.leaseId) throw new Error(CHANGED);
    lease.phase = "returning";
    lease.requestId = request.requestId;
    binding.navigation = this.host.navigationToken(binding.tabId);
    try {
      this.host.previewVisibilityChanged?.(binding.tabId);
      if (!await this.safe(request, binding)) throw new Error(UNSAFE);
      if (binding.lease !== lease || lease.phase !== "returning" || lease.requestId !== request.requestId
        || !this.current(request, binding)) throw new Error(CHANGED);
      this.control.invalidate(binding.tabId);
      binding.token = randomUUID();
      delete binding.lease;
      binding.recheck = true;
      return { ok: true };
    } finally {
      if (binding.lease === lease && lease.requestId === request.requestId) lease.phase = "human";
      this.host.previewVisibilityChanged?.(binding.tabId);
    }
  }
}
