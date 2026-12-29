import type { AgentSessionWrapper } from "../rpc-manager";
import type { SessionCommandRecord, SessionMessageInput } from "../session-message-types";

/**
 * An interrupt is a priority next turn with a single-use, identity-bound Stop.
 * Only an admission which already owns a durable place in the inbox can use it.
 * Completion notifications may otherwise start a new prompt in the idle gap.
 */
export class InterruptHandoffs {
  private readonly releases = new Map<string, () => void>();

  release(id: string) {
    const release = this.releases.get(id);
    this.releases.delete(id);
    release?.();
  }

  async begin(
    replacement: SessionCommandRecord,
    target: NonNullable<SessionMessageInput["interrupt"]>,
    session: AgentSessionWrapper | undefined,
    active: SessionCommandRecord | undefined,
    cancel: (command: SessionCommandRecord, preserve: boolean) => Promise<unknown>,
  ) {
    if (!session?.isAlive()) return;
    const runId = session.getActivePromptRunId();
    const matchesSubmission = !!target.submissionId && active?.source === "ui"
      && active.idempotencyKey === target.submissionId;
    if (target.runId ? target.runId !== runId : !matchesSubmission) return;
    const ownsCommand = active && (runId ? active.runId === runId : matchesSubmission && !active.runId);
    if (!target.runId && !ownsCommand) return;
    if (target.preserveBackground && session.holdBackgroundCompletions) {
      this.releases.set(replacement.commandId, session.holdBackgroundCompletions());
    }
    // The identity check and dispatch are synchronous. In particular, a late
    // attachment upload must never turn into a generic abort of a different run.
    if (active && ownsCommand) await cancel(active, target.preserveBackground);
    else if (runId) await session.send({ type: "abort", runId, preserveBackground: target.preserveBackground });
  }
}
