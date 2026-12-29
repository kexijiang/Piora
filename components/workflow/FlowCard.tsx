"use client";

import { memo, useMemo } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useSubagentQuery, type SubagentDetailResponse } from "@/hooks/useSubagents";
import { isCommandToolName } from "@/lib/command-execution";
import { compareSubagentVersions, isSubagentTool } from "@/lib/subagent-types";
import { toolActivityIcons, toolActivityKind } from "@/lib/tool-activity";
import { summarizeToolDisclosure } from "@/lib/tool-summary";
import type { AgentMessage, ToolResultMessage } from "@/lib/types";
import { AliIcon, type AliIconName } from "../AliIcon";
import { describeSubagentToolCall } from "../subagents/format";
import { computerStep } from "../message-view/computer-step";
import { callStatus, flowText, type FlowCall } from "./turn-flow";
import type { FlowBox } from "./flow-layout";
import { FlowDetails } from "./FlowDetails";
import styles from "./TurnFlow.module.css";

interface NodeProps {
  box: FlowBox;
  sessionId?: string;
  active: boolean;
  queued: boolean;
  phase?: string;
  live?: AgentMessage | null;
}

// A background launch receipt can precede the actual child result. Share the
// existing task card subscription rather than inferring success from the receipt.
function useFlowAgent(node: FlowCall | undefined, sessionId: string | undefined, active: boolean) {
  const seed = node?.agent;
  const observe = node?.call.toolName === "Agent" && (seed ? seed.status === "running"
    : node.result?.deferredPayload || (active && (!node.result || node.result.isStreaming)));
  const query = observe ? new URLSearchParams(seed ? { agentId: seed.agentId } : { toolCallId: node.call.toolCallId }).toString() : undefined;
  const remote = useSubagentQuery<SubagentDetailResponse>(sessionId, query).data?.records?.[0];
  return remote && remote.parentSessionId === sessionId && remote.parentToolCallId === node?.call.toolCallId
    && (!seed || compareSubagentVersions(remote, seed) >= 0) ? remote : seed;
}

function preview(result?: ToolResultMessage) {
  if (!Array.isArray(result?.content)) return;
  const block = result.content.find(item => item?.type === "text" && typeof item.text === "string" && item.text);
  return block?.type === "text" ? block.text.slice(0, 200) : undefined;
}

function useFlowNode({ box, active, sessionId, live, phase, queued }: NodeProps) {
  const { t, locale } = useI18n();
  const node = box.kind === "tool" ? box.node : undefined;
  const agent = useFlowAgent(node, sessionId, active);
  const result = useMemo(() => node && live?.role === "toolResult" && live.toolCallId === node.call.toolCallId
    && (!node.result || node.result.isStreaming) ? { ...live, isStreaming: true } : node?.result, [node, live]);
  const toolStatus = useMemo(() => node && callStatus(node.call.toolName, result, active, agent), [node, result, active, agent]);
  if (node && toolStatus) {
    const { call } = node;
    const { toolName, input } = call;
    const subagent = isSubagentTool(toolName) ? describeSubagentToolCall(toolName, input, agent, t) : null;
    const command = isCommandToolName(toolName);
    const browser = toolName === "browser";
    const summary = summarizeToolDisclosure(toolName, input, undefined, t, locale);
    const icon: AliIconName = browser ? "earth" : subagent ? "robot" : toolActivityIcons[toolActivityKind(toolName)];
    const title = subagent ? subagent.actionLabel ?? t("chat.flow.agent") : summary.title;
    const subject = subagent?.title ?? (command && typeof input?.command === "string" ? input.command : summary.subject ?? summary.detail);
    const state = queued && !agent && !result ? "pending" : toolStatus;
    if (toolName === "computer_control") {
      const step = computerStep(input, result, active);
      const status = t(state === "pending" ? "chat.flow.pending" : step.label);
      return { title: t(`computerStep.action.${step.action}`), subject, status, call, result, agent, durationMs: result?.durationMs,
        icon: "desktop" as const, state, kind: "tool", summary: step.backend ?? t("computer.title"), output: status };
    }
    const status = state === "unknown" ? t("chat.processUnknown")
      : state === "pending" ? t("chat.flow.pending")
      : state === "timed_out" ? t("command.status.timedOut")
      : state === "warning" ? t("command.status.warning") : t(`subagent.${state}`);
    const output = browser ? status : (agent?.status === "running" && (agent.currentActivity || agent.currentTool)) || agent?.error || agent?.result
      || preview(result) || (state === "completed" ? t(result?.content?.length || result?.deferredPayload ? "chat.flow.inChat" : "chat.flow.empty") : status);
    const durationMs = agent
      ? agent.endedAt === undefined ? undefined : agent.endedAt - (agent.attemptStartedAt ?? agent.startedAt)
      : result?.isStreaming ? undefined : result?.durationMs;
    return { title, subject, status, call, result, agent, durationMs, icon, state, kind: subagent ? "agent" : "tool",
      summary: subject || toolName, output };
  }

  const message = box.kind === "message" ? box.step.message : live?.role === "assistant" ? live : undefined;
  const user = message?.role === "user";
  const count = box.kind === "message" ? box.step.batch.length : 0;
  const icon: AliIconName = user ? "user" : "sparkles";
  const title = t(user ? "chat.flow.user" : count || box.kind === "live" ? "chat.flow.assistant" : "chat.flow.reply");
  const failed = user ? message.sendError : message?.stopReason === "error";
  const state = user && message.sendUnconfirmed ? "pending" : failed ? "failed" : box.kind === "live" ? "running"
    : !user && message?.stopReason === "aborted" ? "interrupted" : "completed";
  const text = (message && flowText(message)) || (user ? message.sendError : message?.errorMessage)
    || (count ? t("chat.flow.calls", { count }) : phase || t(user ? "chat.flow.inChat" : "chat.flow.empty"));
  return { title, text, icon, state, status: state === "pending" ? t("chat.sendUnconfirmed") : t(`subagent.${state}`), kind: user ? "user" : "assistant",
    summary: text, output: undefined };
}

export const FlowCard = memo(function FlowCard({ selected, onSelect, ...props }: NodeProps & {
  selected: boolean; onSelect: (id: string) => void;
}) {
  const { box } = props;
  const node = useFlowNode(props);
  const { t } = useI18n();
  return <button type="button" className={styles.node} data-state={node.state} data-flow-kind={node.kind}
    style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
    aria-pressed={selected} onClick={() => onSelect(box.id)}>
    <span className={styles.cardHead}>
      <span className={styles.symbol}><AliIcon name={node.icon} size={15} /></span>
      <strong title={node.title}>{node.title}</strong>
      {(node.output !== undefined || node.state !== "completed") && <span className={styles.state}>{node.status}</span>}
    </span>
    <span className={styles.caption}>{node.summary.slice(0, 240)}</span>
    {node.output !== undefined && <span className={styles.output}>
      <AliIcon name={node.state === "running" ? "activity" : node.state === "completed" && node.icon !== "desktop" ? "check-circle" : "info"} size={14} />
      <span>{node.output.slice(0, 200)}</span>
      <AliIcon name="chevron-right" size={13} aria-label={t("chat.flow.details")} />
    </span>}
  </button>;
});

export function FlowInspector({ onClose, ...props }: NodeProps & { onClose: () => void }) {
  const { title, status, ...data } = useFlowNode(props);
  return <FlowDetails title={title} status={status} sessionId={props.sessionId} onClose={onClose} active={props.active && !props.queued}
    {...("call" in data ? { call: data.call, agent: data.agent, subject: data.subject, result: data.result, durationMs: data.durationMs }
      : { text: data.text })} />;
}
