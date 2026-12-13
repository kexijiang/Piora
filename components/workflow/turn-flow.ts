import { startsChatTurn } from "../../lib/chat-history";
import { commandStatus, isCommandToolName } from "../../lib/command-execution";
import { compareSubagentVersions, projectSubagentMessageDetails, type SubagentDetail } from "../../lib/subagent-types";
import type { AgentMessage, AssistantMessage, ToolCallContent, ToolResultMessage, UserMessage } from "../../lib/types";

export interface FlowCall {
  call: ToolCallContent;
  result?: ToolResultMessage;
  agent?: SubagentDetail;
}

export type FlowStep = { message: UserMessage | AssistantMessage; batch: FlowCall[] };

/** Only project visible text. A reasoning block is not a user-facing step description. */
export function flowText(message: FlowStep["message"]) {
  if (typeof message.content === "string") return message.content;
  return Array.isArray(message.content)
    ? message.content.flatMap(block => block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n")
    : "";
}

// Each branch represents a call issued in the same assistant message.
// The model can batch calls even when the runtime executes them serially.
export function projectTurnFlow(messages: AgentMessage[], sessionId?: string) {
  let start = messages.length - 1;
  while (start > 0 && !startsChatTurn(messages[start])) start--;
  const batches: FlowCall[][] = [];
  const steps: FlowStep[] = [];
  const calls = new Map<string, FlowCall>();
  let stopReason: string | undefined;
  for (let index = Math.max(start, 0); index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "user") steps.push({ message, batch: [] });
    if (message.role === "assistant") {
      stopReason = message.stopReason;
      if (!Array.isArray(message.content)) continue;
      const batch: FlowCall[] = [];
      for (const call of message.content) {
        if (call.type !== "toolCall" || !call.toolCallId || calls.has(call.toolCallId)) continue;
        const node = { call };
        calls.set(call.toolCallId, node);
        batch.push(node);
      }
      if (batch.length) batches.push(batch);
      steps.push({ message, batch });
    }
    if (message.role === "toolResult") {
      const node = calls.get(message.toolCallId);
      if (!node || (message.isStreaming && node.result && !node.result.isStreaming)) continue;
      node.result = message;
    }
    if (message.role === "toolResult" || (message.role === "custom" && message.customType === "piora-subagent-completion")) {
      const agent = projectSubagentMessageDetails(message.details)?.subagent;
      if (!agent || agent.parentSessionId !== sessionId) continue;
      const node = calls.get(agent.parentToolCallId);
      if (node?.call.toolName === "Agent" && (!node.agent || compareSubagentVersions(agent, node.agent) >= 0)) node.agent = agent;
    }
  }
  const anchor = messages[start];
  const promptId = anchor?.role === "user" ? anchor.clientPromptId : undefined;
  return { steps, batches, count: calls.size, stopReason, promptId };
}

export function callStatus(name: string, result: ToolResultMessage | undefined, active: boolean, agent?: SubagentDetail) {
  if (agent) return agent.status;
  if (!result || result.isStreaming) return active ? "running" : "unknown";
  if (isCommandToolName(name)) {
    const status = commandStatus(result);
    return status === "success" ? "completed" : status;
  }
  return result.isError ? "failed" : "completed";
}
