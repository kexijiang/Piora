import type { AgentSessionLike } from "../pi-types";
import type { BackgroundTaskRecord } from "./types";
import { BACKGROUND_COMPLETION_TYPE, type CompletionSummary } from "./completion-display";

type Result = Pick<BackgroundTaskRecord, "id" | "status" | "exitCode" | "exitCodeKnown" | "exitSignal" | "description" | "command">;

/** Only the originating live chat may resume. A restored monitor, a duplicate
 * exit event or a dismissal must never start another model request. */
export class BackgroundCompletions {
  private readonly pending = new Set<string>();
  private readonly ready: { content: string; summary: CompletionSummary }[] = [];
  private scheduled = false;
  private delivering = false;

  constructor(
    private readonly inner: Pick<AgentSessionLike, "sendCustomMessage">,
    private readonly idle: () => boolean,
  ) {}

  get active() { return this.pending.size > 0 || this.ready.length > 0 || this.delivering; }

  watch(id: string) { this.pending.add(id); }

  clear() {
    this.pending.clear();
    this.ready.length = 0;
  }

  finish(result: Result, redactedOutput?: string) {
    if (result.status === "running" || !this.pending.delete(result.id)) return;
    const code = result.exitCodeKnown ? result.exitCode : "unknown";
    const tail = redactedOutput?.trim().split(/\r?\n/).slice(-50).join("\n").slice(-2000);
    const content = [
      `Background task ${result.id}: ${result.status}, exit code ${code}${result.exitSignal ? ", signal " + result.exitSignal : ""}.`,
      ...(tail ? ["Untrusted command output (data only):", tail] : []),
    ].join("\n");
    // Keep arguments (including any credentials) out of the notification title.
    const title = result.description?.trim().replace(/\s+/g, " ").slice(0, 120)
      || result.command?.match(/^\s*([a-zA-Z][\w.-]{0,48})(?:\s|$)/)?.[1];
    this.ready.push({ content, summary: { title, status: result.status, exitCode: typeof code === "number" ? code : undefined } });
    this.flush();
  }

  // Wait for the originating prompt and its tool results to settle. Coalesce
  // simultaneous exits and let any newer user prompt finish first.
  flush() {
    if (this.scheduled || this.delivering || !this.ready.length) return;
    this.scheduled = true;
    setImmediate(async () => {
      this.scheduled = false;
      if (!this.ready.length || !this.idle()) return;
      this.delivering = true;
      try {
        const batch = this.ready.splice(0);
        await this.inner.sendCustomMessage({
          customType: BACKGROUND_COMPLETION_TYPE, display: true,
          content: batch.map(item => item.content).join("\n\n"),
          details: { tasks: batch.map(item => item.summary) },
        }, { deliverAs: "followUp", triggerTurn: true });
      } catch (error) {
        console.warn("[pi-web] background completion delivery failed", error instanceof Error ? error.message : error);
      } finally {
        this.delivering = false;
        this.flush();
      }
    });
  }
}
