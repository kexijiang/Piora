import type { AssistantMessage } from "@earendil-works/pi-ai";
import { verifiedRuntimeCheck } from "../runtime-evidence.ts";
import { checkInstruction } from "./verification/checks.ts";
import { checkObserver } from "./verification/observe.ts";
import type { AgentEvent } from "../rpc/types.ts";
import type { SessionMessageRouter } from "../session-message-router.ts";
import { TERMINAL } from "../automations/reconcile.ts";
import type { Proof, Usage } from "./types.ts";
import { answerText, assistantContext, modelName, selectModel, usageFor } from "./model.ts";
import { errorText, type Execution } from "./runner.ts";
import type { StepResult } from "./runs.ts";
import { requireThat } from "./validation.ts";
import { resolveRole } from "./roles.ts";
import { observeUsage } from "./usage.ts";

/** Observe only the fresh session's admitted command. Exclude hidden reasoning, arguments and raw tool output. */
export function captureAgent(onUsage?: (usage:Usage,ordinal:number) => void, checks?:string[]) {
  const verify=checks?.length ? checkObserver(checks) : undefined;
  let command: string | undefined;
  let closed = false;
  let mixed = false;
  let reply: AssistantMessage | undefined;
  const proofs: Proof[] = [], usages: Usage[] = [];
  const calls = new Map<string, { name: string; args: unknown }>();
  function observe(event: AgentEvent) {
    if (closed) return;
    if (event.type === "prompt_started" && typeof event.commandId === "string") {
      if (command && command !== event.commandId) { closed=true; mixed=true; }
      else command = event.commandId;
      return;
    }
    if (!command) return;
    if (verify && typeof event.commandId==="string" && event.commandId!==command &&
        (event.type==="tool_execution_start" || event.type==="tool_execution_end" || event.type==="message_end")) {
      mixed=true;
      return;
    }
    verify?.observe(event);
    if (event.type === "prompt_done" && event.commandId === command) closed = true;
    if (event.type === "message_end") {
      const item = event.message as AssistantMessage | undefined;
      if (item?.role === "assistant") {
        reply = item;
        const usage = usageFor(item,"");
        onUsage?.(usage,usages.length);
        usages.push(usage);
      }
    }
    const toolId = event.toolCallId, name = event.toolName;
    if (typeof toolId !== "string" || (name !== "bash" && name !== "powershell")) return;
    if (event.type === "tool_execution_start") calls.set(toolId, { name, args: event.args });
    if (event.type === "tool_execution_end") {
      const start = calls.get(toolId);
      calls.delete(toolId);
      if (start?.name !== name) return;
      const check = verifiedRuntimeCheck(start.args, event.result, event.isError === true);
      if (check && proofs.length < 36) proofs.push({ kind: "command", label: check, detail: name + " · exit 0 · " + toolId, at: Date.now() });
    }
  }
  function result(commandId: string, fallback: string, error?: string): StepResult {
    if (((command || verify) && command !== commandId) || (verify && mixed)) {
      return { proofs: [], output: "", unknown: true, error: "commandMismatch" };
    }
    const usage = {
      model: [...new Set(usages.map(u => u.model).filter(Boolean))].join(", ") || fallback,
      tokens: usages.reduce((sum,u) => sum + u.tokens, 0),
      ...(usages.length && usages.every(u => u.cost !== undefined) ? { cost: usages.reduce((sum,u) => sum + u.cost!, 0) } : {}),
    };
    let output = "";
    if (!error) {
      try {
        requireThat(reply, "Missing final response. Check the session before retrying.");
        output = answerText(reply);
        proofs.push({ kind: "model", label: "response", detail: usage.model, at: Date.now() });
      } catch (e) { return { proofs, output, usage, unknown: true, error: errorText(e), ...(verify ? {verification:verify.snapshot()} : {}) }; }
    }
    return { proofs, output, usage, error, ...(verify ? {verification:verify.snapshot()} : {}) };
  }
  return { observe, result };
}

async function waitForResult(router: SessionMessageRouter, sessionId: string, commandId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<{ status: string; error?: string }>((resolve, reject) => {
    const dispose = () => {
      unsubscribe();
      signal.removeEventListener("abort", abort);
    };
    const settle = (status: string, error?: string) => { dispose(); resolve({ status, error }); };
    const abort = () => { dispose(); reject(signal.reason); };
    const unsubscribe = router.subscribeEvents(sessionId, e => {
      if (e.commandId === commandId && e.status && TERMINAL.has(e.status)) settle(e.status, e.errorMessage);
    });
    signal.addEventListener("abort", abort, { once: true });
    void router.getCommand(commandId, sessionId).then(current => {
      if (TERMINAL.has(current.status)) settle(current.status, current.errorMessage);
    }).catch(error => { dispose(); reject(error); });
  });
}

export async function performAgent({ run, signal, link }: Execution, prompt: string): Promise<StepResult> {
  const step = run.app.spec.steps[run.cursor];
  const binding = resolveRole(run.app.binding,step);
  const { cwd, model, thinkingLevel } = await selectModel(binding);
  const [{ createSession }, { getSessionMessageRouter }] = await Promise.all([
    import("../session-creation"), import("../session-message-router"),
  ]);
  signal.throwIfAborted();
  const context = assistantContext(binding, prompt,step.role);
  const { session, sessionId } = await createSession({
    cwd, name: run.app.spec.title + " · " + run.app.spec.steps[run.cursor].title,
    initialModel: { provider: model.provider, modelId: model.id }, thinkingLevel,
  });
  const router = getSessionMessageRouter();
  const observer = captureAgent((usage,ordinal)=>observeUsage({kind:"agent",run,ordinal},
    {...usage,model:usage.model || modelName(model)}),step.checks);
  const off = session.onEvent(observer.observe);
  // Reuse the router's automation recovery fence. A restarted session must not replay our queued action.
  const key = "automation:studio:" + run.id + ":" + run.attempts.length;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)]);
  let submitted = false;
  try {
    link({ sessionId });
    deadline.throwIfAborted();
    submitted = true;
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: sessionId, source: "system", delivery: "next_turn", inputMode: "text",
      idempotencyKey: key, content: (binding.language === "zh-CN" ? "工作室任务" : "Studio task") +
        " · " + run.app.spec.title + " v" + run.app.revision + "\n\n" + prompt + "\n\n" + context +
        checkInstruction(step.checks,binding.language),
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
    link({ sessionId, commandId: receipt.commandId });
    const terminal = await waitForResult(router, sessionId, receipt.commandId, deadline);
    const result = observer.result(receipt.commandId, modelName(model),
      terminal.status === "completed" ? undefined : terminal.error || terminal.status);
    if (terminal.status !== "completed") result.unknown = true;
    return result;
  } catch (error) {
    if (submitted) {
      await router.cancelPromptSubmission({ targetSessionId: sessionId, idempotencyKey: key }).catch(() => {});
    } else session.destroy();
    return { output: "", proofs: [], unknown: submitted, error: errorText(error) };
  } finally { off(); }
}
