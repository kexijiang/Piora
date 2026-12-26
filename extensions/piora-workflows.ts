import { Type } from "typebox";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getWorkflowRuntime, planToolAllowed, type WorkflowRuntime } from "../lib/workflow-runtime.ts";
import type { WorkflowStore } from "../lib/workflow-store.ts";
import {
  buildIncompleteTurnResumePrompt,
  classifyGoalAssistantOutcome,
  injectWorkflowContextIntoMessages,
  MAX_INCOMPLETE_RESUMES_PER_TURN,
  serializeWorkflowContextSnapshot,
  WORKFLOW_GOAL_CONTINUE_CUSTOM_TYPE,
  WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE,
} from "../lib/workflow/goal-continuation.ts";

const TodoStepSchema = Type.Object({
  stage: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: "Stage name. Use the same name for consecutive steps in one pipeline stage." })),
  stageHint: Type.Optional(Type.String({ minLength: 1, maxLength: 160, description: "Optional note for the stage, e.g. human review required." })),
  id: Type.String({ minLength: 1, maxLength: 100 }),
  label: Type.String({ minLength: 1, maxLength: 500 }),
  status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")]),
});

/** Workflow controls use unique tool names, leaving installed /plan and /goal commands intact. */
export function createWorkflowExtension(options: { store?: WorkflowStore } = {}) {
  return (api: ExtensionAPI) => {
    let runtime: WorkflowRuntime | undefined;
    let detach: (() => void) | undefined;
    let lastAssistantInRun: Record<string, unknown> | undefined;
    let pendingIncompleteResume = false;
    let incompleteResumesInTurn = 0;

    api.on("session_start", (_event, ctx) => {
      detach?.();
      lastAssistantInRun = undefined;
      pendingIncompleteResume = false;
      incompleteResumesInTurn = 0;
      runtime = getWorkflowRuntime(ctx.sessionManager.getSessionId(), options.store);
      detach = runtime.attach(() => api.getActiveTools());
    });
    api.on("session_shutdown", () => {
      lastAssistantInRun = undefined;
      pendingIncompleteResume = false;
      incompleteResumesInTurn = 0;
      runtime?.dispose();
      detach?.();
      detach = undefined;
    });
    api.on("before_agent_start", event => {
      lastAssistantInRun = undefined;
      pendingIncompleteResume = false;
      incompleteResumesInTurn = 0;
      const instruction = runtime?.beginTurn();
      if (instruction) return { systemPrompt: `${event.systemPrompt}\n\n<piora_workflow>\n${instruction}\n</piora_workflow>` };
    });
    // SDK follow-up runs emit agent_start without another before_agent_start.
    // Capture every loop's identity so budget settlement cannot silently stop,
    // while keeping incomplete-turn recovery inside the same logical turn.
    api.on("agent_start", () => {
      lastAssistantInRun = undefined;
      if (pendingIncompleteResume) {
        pendingIncompleteResume = false;
        return;
      }
      incompleteResumesInTurn = 0;
      runtime?.beginTurn();
    });
    api.on("context", event => {
      const snapshot = runtime?.getSnapshot();
      if (!snapshot?.current || snapshot.mode === "agent") return;
      const stateText = serializeWorkflowContextSnapshot(snapshot.current, snapshot.todoSteps);
      return { messages: injectWorkflowContextIntoMessages(event.messages, stateText) };
    });
    api.on("tool_call", event => {
      let state;
      try { state = runtime?.getSnapshot(); }
      catch { return { block: true, reason: "Workflow state cannot be read safely. No tool was executed; restore the workflow state before continuing." }; }
      if (state?.mode === "plan" && !planToolAllowed(event.toolName, event.input)) return { block: true, reason: "Plan mode permits inspection and plan submission only. This tool/action was not executed. Ask the user to approve the plan or switch to Agent before implementation. Shell and unknown tools are unavailable in Plan mode." };
      if (state?.mode === "plan" && state.current?.status === "awaiting_approval") return { block: true, reason: "The plan is awaiting user review; no further tools may run until the user decides." };
      if (state?.mode === "goal" && state.current && state.current.status !== "running") return { block: true, reason: "The goal is no longer running. Wait for the user's next action." };
    });
    api.on("tool_result", event => {
      incompleteResumesInTurn = 0;
      if (!event.isError) runtime?.recordToolEvidence(event.toolName, event.content);
    });
    api.on("agent_end", event => {
      const last = [...event.messages].reverse().find(message => message.role === "assistant");
      lastAssistantInRun = last as Record<string, unknown> | undefined;
      if (last && "stopReason" in last && last.stopReason === "aborted") {
        runtime?.onAbort();
      }
    });
    api.on("agent_before_settle", event => {
      const last = lastAssistantInRun
        ?? [...event.context.contextMessages].reverse().find(message => message.role === "assistant");
      lastAssistantInRun = undefined;

      if (!runtime) return;
      const snapshot = runtime.getSnapshot();
      if (snapshot.mode !== "goal" || snapshot.current?.kind !== "goal") return;

      if (event.outcome === "aborted") {
        runtime.onAbort();
        return;
      }
      if (event.outcome === "error") {
        runtime.endTurn(true);
        return;
      }

      const kind = classifyGoalAssistantOutcome(last);
      if (kind === "aborted") {
        runtime.onAbort();
        return;
      }
      if (kind === "error") {
        runtime.endTurn(true);
        return;
      }
      if (kind === "terminated_tool_batch") {
        runtime.onAbort();
        return;
      }
      if (
        (kind === "incomplete_truncated" || kind === "incomplete_thinking_only")
        && runtime.canContinueIncompleteTurn()
        && incompleteResumesInTurn < MAX_INCOMPLETE_RESUMES_PER_TURN
      ) {
        incompleteResumesInTurn++;
        pendingIncompleteResume = true;
        return {
          entries: [
            ...event.entries,
            {
              type: "custom_message" as const,
              customType: WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE,
              content: buildIncompleteTurnResumePrompt(kind),
              display: false,
              details: { runId: snapshot.current.id, attempt: incompleteResumesInTurn, kind },
            },
          ],
          continue: true,
        };
      }

      incompleteResumesInTurn = 0;
      const continuation = runtime.endTurn(false);
      if (!continuation) return;
      const after = runtime.getSnapshot();
      return {
        entries: [
          ...event.entries,
          {
            type: "custom_message" as const,
            customType: WORKFLOW_GOAL_CONTINUE_CUSTOM_TYPE,
            content: continuation,
            display: true,
            details: {
              runId: after.current?.id,
              completedTurns: after.current?.turnsUsed,
              turnBudget: after.current?.turnBudget,
            },
          },
        ],
        continue: true,
      };
    });
    api.registerTool(defineTool({
      name: "piora_submit_plan", label: "Submit plan", description: "Submit a complete plan for user review in Piora Plan mode. Include objective, scope, implementation steps and validation. The host persists this Markdown snapshot as an editable PLAN.md; this does not authorize implementation.",
      executionMode: "sequential",
      parameters: Type.Object({ title: Type.String({ minLength: 1, maxLength: 500 }), markdown: Type.String({ minLength: 1, maxLength: 100_000 }) }),
      async execute(_id, params) {
        if (!runtime) throw new Error("Workflow session unavailable");
        const snapshot = runtime.submitPlan(params.title, params.markdown);
        return { content: [{ type: "text" as const, text: "Plan saved and awaiting user review. Stop planning and wait for the user's action." }], details: { workflow: snapshot } };
      },
    }));
    api.registerTool(defineTool({
      name: "piora_update_goal", label: "Update goal", description: "Record progress, step checklist, and acceptance evidence for the current Piora Goal. The original objective cannot be changed. Criteria are locked after their first declaration. Completed requires every criterion verified with concrete observed evidence; waiting requires a reason. Do not report unrun checks as verified.",
      executionMode: "sequential",
      parameters: Type.Object({
        progress: Type.String({ minLength: 1, maxLength: 20_000 }),
        criteria: Type.Optional(Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 100 }), text: Type.String({ minLength: 1, maxLength: 5000 }), evidence: Type.String({ maxLength: 20_000 }), status: Type.Union([Type.Literal("pending"), Type.Literal("verified")]) }), { minItems: 1, maxItems: 50 })),
        steps: Type.Optional(Type.Array(TodoStepSchema, { minItems: 0, maxItems: 50 })),
        status: Type.Optional(Type.Union([Type.Literal("running"), Type.Literal("completed"), Type.Literal("waiting")])),
        reason: Type.Optional(Type.String({ maxLength: 5000 })),
      }),
      async execute(_id, params) {
        if (!runtime) throw new Error("Workflow session unavailable");
        const snapshot = runtime.updateGoal(params);
        return { content: [{ type: "text" as const, text: `Goal state: ${snapshot.current?.status}. Evidence is recorded as the agent's report.` }], details: { workflow: snapshot } };
      },
    }));
    api.registerTool(defineTool({
      name: "piora_update_steps", label: "Update steps", description: "Update the live step checklist displayed above the composer (pending, in_progress, completed). For multi-stage work, group consecutive steps with a shared stage name to show a progress pipeline. Preserve stage and stageHint when updating steps.",
      executionMode: "sequential",
      parameters: Type.Object({
        steps: Type.Array(TodoStepSchema, { minItems: 0, maxItems: 50 }),
      }),
      async execute(_id, params) {
        if (!runtime) throw new Error("Workflow session unavailable");
        const snapshot = runtime.updateTodoSteps(params.steps);
        return { content: [{ type: "text" as const, text: `Updated ${snapshot.todoSteps?.length ?? 0} workflow steps.` }], details: { workflow: snapshot } };
      },
    }));
  };
}

export default createWorkflowExtension();
