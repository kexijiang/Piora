import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readBrowserUserWait, readBrowserUserWaitOutcome } from "../browser-user-wait";
import { commandOperationView } from "../chat-command-events";
import { getRpcSession, type AgentSessionWrapper } from "../rpc-manager";
import { SessionControlStore } from "../session-control-store";
import { readToolPermission } from "../tool-permission-store";
import type { ToolPermissionState } from "../tool-permission-policy";
import { inactiveToolReviews } from "../tool-review-store";
import { readInlineWorkflowState } from "../workflow-runtime";
import { inlineWorkflowFields } from "./history-response";
import { MAX_CHAT_TIMING_IDS, type ChatStateBundle } from "./state-bundle-types";

export function readSessionToolReviews(id: string, rpc = getRpcSession(id)) {
  return rpc?.isAlive() ? rpc.getRuntimeToolReviews() : inactiveToolReviews(getAgentDir(), id);
}

export async function readSessionStateBundle(
  id: string, query: URLSearchParams, rpc?: AgentSessionWrapper, readTail?: () => Promise<string[]>,
): Promise<ChatStateBundle> {
  const alive = rpc?.isAlive() ? rpc : undefined;
  const running = Boolean(alive?.isRunning());
  const explicitTimingIds = query.getAll("timingPromptId");
  const timingIds = explicitTimingIds.length || !readTail
    ? Promise.resolve(explicitTimingIds) : readTail().catch(() => []);
  const recoveredKeys = new Set(query.getAll("trackedPromptId").filter(key => key && key.length <= 512).slice(0, 100));
  const store = new SessionControlStore();
  const operationsRequest = timingIds.then(async keys => {
    const timingPromptIds = [...new Set(keys.filter(key => key && key.length <= 512))].slice(0, MAX_CHAT_TIMING_IDS);
    const operations = await store.readOperationPage(id, { offset: 0, trackedIds: new Set(), recoveredKeys, timingKeys: new Set(timingPromptIds) });
    return { operations, timingPromptIds };
  });
  const [state, { operations, timingPromptIds }, workflow, toolReviews] = await Promise.all([
    alive?.send({ type: "get_state", view: "chat" }),
    operationsRequest,
    Promise.resolve().then(() => readInlineWorkflowState(id)),
    Promise.resolve().then(() => readSessionToolReviews(id, alive)),
  ]);
  const toolPermission = (state as { toolPermission?: ToolPermissionState } | undefined)?.toolPermission ?? readToolPermission(id, getAgentDir());
  return {
    sessionId: id, running, state, ...inlineWorkflowFields(workflow), toolPermission, toolReviews,
    commandSnapshot: {
      items: operations?.commands.map(commandOperationView) ?? [],
      nextOffset: operations?.nextOffset ?? null, taskTiming: operations?.taskTiming ?? null,
    },
    taskTimings: operations?.taskTimings ?? [], timingPromptIds,
    browserWait: { wait: readBrowserUserWait(id), outcome: readBrowserUserWaitOutcome(id) },
  };
}
