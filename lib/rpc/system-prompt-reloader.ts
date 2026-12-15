import type { AgentRuntimeProfile } from "../agent-runtime-profile";
import { invalidateModelsCache } from "../models-cache";
import type { AgentSessionLike, ExtensionUiContextLike } from "../pi-types";
import type { PromptBudgetReport } from "../prompt-runtime/budget";
import { invalidateSessionListCache } from "../session-reader";
import {
  appendSessionSystemPromptBinding,
  createSessionSystemPromptBinding,
  readLatestSessionSystemPromptBinding,
} from "../session-system-prompt";
import { readProjectSystemPromptConfig } from "../system-prompt-config";
import type { SessionSystemPromptBinding, SystemPromptSelection } from "../system-prompt-types";
import type { AgentEvent } from "./types";

// Use the host's calendar day, not a UTC slice. Keep the prompt cache stable
// between requests on the same day and refresh even during a multi-turn run.
function localDateInstruction(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const offset = -now.getTimezoneOffset();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    || `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `Today's local date is ${day} (${zone}). Use this for relative dates. Dates in earlier messages, summaries and tool results are historical, including previous date command output.`;
}

export interface SystemPromptReloaderHost {
  readonly sessionId: string;
  readonly runtimeProfile: AgentRuntimeProfile;
  readonly projectRoot: string;
  getInner: () => AgentSessionLike;
  isAlive: () => boolean;
  isRunning: () => boolean;
  assertSessionIdle: (action: string) => void;
  waitForExtensionsBound: () => Promise<void>;
  clearUiStatusesAndWidgets: () => void;
  createExtensionUiContext: () => ExtensionUiContextLike;
  reapplySessionCapabilities: () => void;
  getPromptBudget?: () => PromptBudgetReport | null;
  emit: (event: AgentEvent) => void;
}

export class SystemPromptReloader {
  forceEmptySystemPrompt = false;
  private promptProjectionInstalled = false;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private reloadRequested = 0;
  private reloadApplied = 0;
  private reloading = false;

  constructor(private readonly host: SystemPromptReloaderHost) {}

  setForceEmptySystemPrompt(force: boolean): void {
    this.forceEmptySystemPrompt = force;
    this.applyForcedEmptySystemPrompt();
  }

  applyForcedEmptySystemPrompt(): void {
    if (this.promptProjectionInstalled) return;
    this.promptProjectionInstalled = true;
    const inner = this.host.getInner();
    const previous = inner.agent.transformContext?.bind(inner.agent);
    inner.agent.transformContext = async (messages, signal) => {
      const projected = previous ? await previous(messages, signal) : messages;
      if (!this.forceEmptySystemPrompt) {
        if (this.host.runtimeProfile !== "normal") return projected;
        // Project onto a copy of the leading message. Persisting the date in
        // the SDK transcript would make yesterday's instructions reappear.
        const head = projected[0];
        if (head?.role !== "system") {
          // Older chats may begin with a user message, before the SDK started
          // recording system messages in the transcript.
          return [{ role: "system", content: localDateInstruction(), timestamp: Date.now() }, ...projected];
        }
        return [
          { ...head, sections: { ...head.sections, pioraLocalDate: localDateInstruction() } },
          ...projected.slice(1),
        ];
      }
      // Pi 1.0 replays prompt state from system messages; the state getter is
      // readonly and SessionManager remains authoritative for raw history.
      return [
        { role: "system", content: "", toolsAdded: [], timestamp: Date.now() },
        ...projected.filter(message => message.role !== "system"),
      ];
    };
  }

  getEffectivePrompt(): string {
    if (this.forceEmptySystemPrompt) return "";
    const inner = this.host.getInner();
    const prompt = inner.systemPrompt ?? inner.agent.state?.systemPrompt ?? "";
    return this.host.runtimeProfile === "normal" && prompt ? `${prompt}\n\n${localDateInstruction()}` : prompt;
  }

  getBinding(): SessionSystemPromptBinding | null {
    return readLatestSessionSystemPromptBinding(this.host.getInner().sessionManager.getEntries());
  }

  async setBinding(selection: SystemPromptSelection): Promise<SessionSystemPromptBinding> {
    this.host.assertSessionIdle("change the system prompt");
    if (this.host.runtimeProfile !== "normal") throw new Error("System prompt templates are available only for normal sessions.");
    const previous = this.getBinding();
    const binding = createSessionSystemPromptBinding(selection, readProjectSystemPromptConfig(this.host.projectRoot), previous);
    appendSessionSystemPromptBinding(this.host.getInner().sessionManager, binding);
    invalidateSessionListCache();
    await this.requestReload();
    return binding;
  }

  async requestReload(): Promise<"reloaded" | "deferred" | "skipped"> {
    if (!this.host.isAlive() || this.host.runtimeProfile !== "normal") return "skipped";
    this.reloadRequested += 1;
    if (this.host.isRunning() || this.reloading) {
      this.scheduleReload();
      return "deferred";
    }
    await this.flushReload();
    return "reloaded";
  }

  dispose(): void {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  private scheduleReload(): void {
    if (!this.host.isAlive() || this.reloadTimer) return;
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      void this.flushReload().catch((error) => {
        console.error("[pi-web] deferred system prompt reload failed:", error instanceof Error ? error.message : error);
        this.scheduleReload();
      });
    }, 250);
  }

  private async flushReload(): Promise<void> {
    if (!this.host.isAlive() || this.reloadApplied >= this.reloadRequested) return;
    if (this.host.isRunning() || this.reloading) {
      this.scheduleReload();
      return;
    }
    this.reloading = true;
    const revision = this.reloadRequested;
    try {
      await this.host.waitForExtensionsBound();
      this.host.clearUiStatusesAndWidgets();
      const inner = this.host.getInner();
      await inner.reload();
      if (typeof inner.bindExtensions !== "function") {
        inner.extensionRunner.setUIContext?.(this.host.createExtensionUiContext(), "rpc");
      }
      this.host.reapplySessionCapabilities();
      this.reloadApplied = revision;
      invalidateModelsCache();
      const promptBudget = this.host.getPromptBudget?.() ?? null;
      this.host.emit({
        type: "system_prompt_reloaded",
        sessionId: this.host.sessionId,
        systemPrompt: this.getEffectivePrompt(),
        ...(promptBudget ? { promptBudget } : {}),
      });
    } finally {
      this.reloading = false;
      if (this.reloadApplied < this.reloadRequested) this.scheduleReload();
    }
  }
}
