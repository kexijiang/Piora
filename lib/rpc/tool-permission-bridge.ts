import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike } from "../pi-types";
import { isSubagentTool } from "../subagent-types";
import { recordPromptFileTouch } from "../prompt-file-changes";
import { getActivePromptRun } from "../prompt-run-registry";
import { isRoomReplyTool } from "../rooms/active-control";
import { readEffectiveToolPermission, readToolApprovalSettings } from "../tool-approval-settings";
import { ToolReviewController } from "../tool-permission-gate";
import { isPermissionMode } from "../tool-permission-policy";
import { readToolPermission, selectToolPermission, writeToolPermission } from "../tool-permission-store";
import { readBrowserReviewTarget } from "../tool-review-browser";
import { collectReviewEvidence } from "../tool-review-evidence";
import { runToolReviewModel } from "../tool-review-model";
import type { ToolReviewModel } from "../tool-review-types";
import type { AgentEvent } from "./types";

export interface ToolPermissionBridgeHost {
  readonly sessionId: string;
  getCwd: () => string;
  getInner: () => AgentSessionLike;
  isAlive: () => boolean;
  isStopping: () => boolean;
  getAbortGeneration: () => number;
  getActivePromptRunId: () => string | undefined;
  isToolAllowedByCapability: (name: string) => boolean;
  allowsWorkspaceTool?: (name: string) => boolean;
  emit: (event: AgentEvent) => void;
  abortSession: (reason?: string, detail?: string) => void;
  releaseToolApprovals: () => void;
  requestToolApprovalUi: (toolName: string, message: string, signal?: AbortSignal) => Promise<"once" | "full" | "deny">;
}

export class ToolPermissionBridge {
  private readonly hostActions = new Map<string, AbortSignal>();
  private permissionRunners = new WeakSet<object>();
  private toolReviews: ToolReviewController | undefined;
  private declinedRoomReplyRunId?: string;
  private reviewModel: { provider: string; id: string } | undefined;
  private readonly reviewInvoker: ToolReviewModel;

  constructor(
    private readonly host: ToolPermissionBridgeHost,
    private readonly permissionParent?: ToolPermissionBridge,
    reviewInvoker?: ToolReviewModel,
  ) {
    this.reviewInvoker = reviewInvoker ?? runToolReviewModel;
  }

  reviews(): ToolReviewController {
    return this.toolReviews ??= new ToolReviewController({
      root: getAgentDir(),
      sessionId: this.host.sessionId,
      reviewer: input => this.reviewInvoker(input),
      emit: review => this.host.emit({ type: "tool_review", review }),
      stop: (detail?: string) => { this.host.abortSession("tool_review_denied", detail); },
    });
  }

  clearReviewModel(): void {
    this.reviewModel = undefined;
  }

  setReviewModelIfUnset(model: { provider: string; id: string } | undefined): void {
    this.reviewModel ??= model;
  }

  setReviewModel(model: { provider: string; id: string } | undefined): void {
    this.reviewModel = model;
  }

  finishToolCall(toolCallId: string, isError: boolean): void {
    (this.permissionParent ?? this).toolReviews?.finish(toolCallId, isError);
  }

  invalidate(): void {
    this.toolReviews?.invalidate();
  }

  invalidateParent(): void {
    this.permissionParent?.toolReviews?.invalidate();
  }

  cancel(): void {
    this.toolReviews?.cancel();
  }

  refreshToolApprovals(): void {
    this.toolReviews?.invalidate();
    if (!readToolApprovalSettings().enabled) this.host.releaseToolApprovals();
  }

  /** Explicit host actions use the same extension hooks, project policy, approval UI and audit as model calls. */
  async withWorkspaceTool<T>(name: "read" | "write", args: { path: string; content?: string }, signal: AbortSignal,
    run: (id: string) => Promise<T>): Promise<T | undefined> {
    const inner = this.host.getInner();
    const runner = inner.extensionRunner;
    const allowed = () => this.host.isAlive() && !this.host.isStopping() && !signal.aborted
      && !this.host.getActivePromptRunId() && this.host.isToolAllowedByCapability(name)
      && inner.getActiveToolNames().includes(name) && inner.extensionRunner === runner;
    if (!allowed() || this.permissionParent || !this.permissionRunners.has(runner) || !runner.emitToolCall || this.hostActions.size) return;
    const id = "host_" + crypto.randomUUID();
    this.hostActions.set(id, signal);
    let failed = true;
    try {
      const input = { ...args };
      const decision = await runner.emitToolCall({ type: "tool_call", toolName: name, toolCallId: id, input });
      if (decision?.block || !allowed() || JSON.stringify(input) !== JSON.stringify(args)) return;
      const result = await run(id);
      failed = false;
      return result;
    } finally {
      this.hostActions.delete(id);
      this.finishToolCall(id, failed);
    }
  }

  getToolPermission() {
    return readToolPermission(this.host.sessionId, getAgentDir());
  }

  setToolPermission(mode: unknown, rememberDefault: unknown) {
    if (!isPermissionMode(mode)) throw new Error("Invalid permission mode");
    const permission = rememberDefault === true
      ? selectToolPermission(this.host.sessionId, mode, getAgentDir())
      : writeToolPermission(this.host.sessionId, mode, getAgentDir());
    this.host.emit({ type: "tool_permission_changed", permission });
    this.toolReviews?.invalidate();
    if (permission.mode === "full") this.host.releaseToolApprovals();
    return permission;
  }

  installToolPermissions(): void {
    const inner = this.host.getInner();
    const runner = inner.extensionRunner;
    if (this.permissionRunners.has(runner) || !runner.emitToolCall || !runner.hasHandlers) return;
    this.permissionRunners.add(runner);
    const hasHandlers = runner.hasHandlers.bind(runner);
    const emitToolCall = runner.emitToolCall.bind(runner);
    runner.hasHandlers = event => event === "tool_call" || hasHandlers(event);
    runner.emitToolCall = async event => {
      if (event.toolName === "computer_control" && inner.settingsManager?.getBlockImages?.()) {
        const { operation, input } = (event.input ?? {}) as { operation?: unknown; input?: { use_vision?: unknown } };
        if ((operation === "Snapshot" && input?.use_vision === true) || (typeof operation === "string"
          && ["observe", "verify", "zoom", "click", "drag", "scroll", "type", "key", "invoke", "wait", "Screenshot"].includes(operation))) {
          return { block: true, reason: "Computer control needs tool images. Disable images.blockImages before operating a window." };
        }
      }
      if (this.host.allowsWorkspaceTool && !this.host.allowsWorkspaceTool(event.toolName)) {
        return { block: true, reason: "This Team Agent has a read-only workspace policy." };
      }
      const owner = this.permissionParent ?? this;
      const generation = this.host.getAbortGeneration();
      const runId = this.host.getActivePromptRunId();
      const hostSignal = this.hostActions.get(event.toolCallId);
      const active = () => !hostSignal?.aborted && this.host.isAlive() && !this.host.isStopping() && generation === this.host.getAbortGeneration()
        && this.host.getActivePromptRunId() === runId && (!this.permissionParent || this.permissionParent.host.isAlive());
      const result = await emitToolCall(event);
      if (result?.block) return result;
      if (this.permissionParent && !this.host.isToolAllowedByCapability(event.toolName)) return { block: true, reason: "The parent no longer permits this tool." };
      // Delegation itself has no external effect; every actual child tool still
      // passes through the parent's ordinary permission controller below.
      if (isSubagentTool(event.toolName)) return active() && this.host.isToolAllowedByCapability(event.toolName) ? result : { block: true, reason: "Subagents are disabled." };
      // A public explanation of a rejected reply is still a public reply.
      // Restrict retries to this member's current room run, including tool batches.
      const prompt = isRoomReplyTool(event.toolName, event.input) ? getActivePromptRun(this.host.sessionId) : undefined;
      const roomRunId = prompt?.source === "room" && prompt.roomContext ? prompt.runId : undefined;
      if (roomRunId && roomRunId === this.declinedRoomReplyRunId) {
        return { block: true, reason: "The user declined this room reply. Do not post a message or reaction in this turn." };
      }
      const allowActiveTool = async () => {
        const filePath = (event.input as { path?: unknown } | undefined)?.path;
        if (!hostSignal && active() && (event.toolName === "write" || event.toolName === "edit") && typeof filePath === "string") {
          await recordPromptFileTouch(owner.host.sessionId, filePath, this.host.getCwd());
        }
        return active() ? result : { block: true, reason: "Operation cancelled." };
      };
      if (!readToolApprovalSettings().enabled) return allowActiveTool();
      const reviews = owner.reviews();
      const allowed = await reviews.authorize({
        name: event.toolName,
        args: event.input,
        toolCallId: event.toolCallId,
        runId: hostSignal ? event.toolCallId : runId ?? `runtime-${generation}`,
        // Idle actions have no active prompt. Never reuse the previous turn's model authorization.
        model: hostSignal ? undefined : owner.reviewModel,
        read: () => readEffectiveToolPermission(owner.host.sessionId, getAgentDir()),
        active,
        evidence: async signal => collectReviewEvidence({
          name: event.toolName,
          args: event.input,
          cwd: this.host.getCwd(),
          tool: inner.getAllTools().find(tool => tool.name === event.toolName),
          browser: event.toolName === "browser" ? await readBrowserReviewTarget(this.host.sessionId, event.input, signal) : undefined,
        }),
        ask: (message, signal) => owner.host.requestToolApprovalUi(event.toolName,
          event.toolName === "computer_control" ? message + "\nWindows · 允许后请切回目标窗口 / Return to the target window after approving." : message,
          hostSignal && signal ? AbortSignal.any([signal, hostSignal]) : hostSignal ?? signal),
        onManualDeny: () => {
          if (roomRunId) this.declinedRoomReplyRunId = roomRunId;
        },
        grantFull: () => {
          const permission = selectToolPermission(owner.host.sessionId, "full", getAgentDir());
          owner.host.emit({ type: "tool_permission_changed", permission });
          owner.host.releaseToolApprovals();
        },
      });
      return allowed ? allowActiveTool() : { block: true, ...(reviews.stopped ? { terminate: true } : {}), reason: "Tool operation was declined, invalidated or cancelled. Do not retry through another tool." };
    };
  }
}
