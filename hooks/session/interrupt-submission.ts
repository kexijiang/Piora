import type { DispatchReceipt } from "@/lib/session-message-types";

export interface PromptSubmission {
  runId: number;
  sid: string;
  idempotencyKey: string;
  pending: boolean;
  commandId: string | null;
  interruptTarget?: { expectedRunId?: string; expectedSubmissionId?: string };
}

export function beginInterruptSubmission(
  current: { current: PromptSubmission | null },
  sid: string | null,
  generation: number,
  serverRun: { sid: string; id: string } | null,
  id: string,
) {
  if (!sid) return;
  const previous = current.current;
  const original = previous?.sid === sid && previous.runId === generation ? previous : null;
  const target = serverRun?.sid === sid ? { expectedRunId: serverRun.id }
    : original ? { expectedSubmissionId: original.idempotencyKey } : {};
  const next: PromptSubmission = {
    sid, runId: generation, idempotencyKey: id, pending: true, commandId: null, interruptTarget: target,
  };
  current.current = next;
  return {
    target,
    finish(receipt?: DispatchReceipt) {
      next.pending = false;
      delete next.interruptTarget;
      if (current.current !== next) return;
      if (receipt?.sessionId === sid) next.commandId = receipt.commandId;
      else current.current = previous;
    },
  };
}
