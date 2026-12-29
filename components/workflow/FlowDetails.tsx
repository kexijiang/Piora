"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useDeferredToolPayload } from "@/hooks/session/useDeferredToolPayload";
import { isCommandToolName, toolResultText } from "@/lib/command-execution";
import { formatStatusDuration } from "@/lib/status-duration";
import type { SubagentDetail } from "@/lib/subagent-types";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";
import { AliIcon } from "../AliIcon";
import { BrowserFlowPreview } from "../browser-preview/BrowserActivityCard";
import { safeJson } from "../message-view/shared";
import { ComputerStepCard } from "../message-view/ComputerStepCard";
import { SubagentActivity, SubagentSummary } from "../SubagentInspector";
import css from "./FlowDetails.module.css";

interface Props {
  title: string;
  status: string;
  subject?: string;
  text?: string;
  call?: ToolCallContent;
  result?: ToolResultMessage;
  agent?: SubagentDetail;
  sessionId?: string;
  durationMs?: number;
  active?: boolean;
  onClose: () => void;
}

const PREVIEW_CHARS = 4096;

function DetailText({ value, code, tail }: { value: string; code?: boolean; tail?: boolean }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const long = value.length > PREVIEW_CHARS;
  const preview = expanded || !long ? value : tail
    ? "…\n" + value.slice(-PREVIEW_CHARS)
    : value.slice(0, PREVIEW_CHARS) + "…";
  return <>
    {code ? <pre className={css.code}>{preview}</pre> : <p className={css.prose}>{preview}</p>}
    {long && <button type="button" className={css.more} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {t(expanded ? "chat.collapseFullContent" : "chat.expandFullContent")}
    </button>}
  </>;
}

function AgentActivity({ agent, durationMs }: { agent: SubagentDetail; durationMs?: number }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return <>
    <button type="button" data-flow-transcript className={css.disclosure} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <AliIcon name="activity" size={15} />{t("chat.flow.transcript")}
      <AliIcon name={expanded ? "chevron-down" : "chevron-right"} size={14} />
    </button>
    {expanded && <SubagentActivity record={agent} toolCallId={agent.parentToolCallId} />}
    <div data-flow-output>
      <SubagentSummary record={agent} compact showDuration={durationMs === undefined} />
    </div>
  </>;
}

function ToolDetails({ call, sessionId, result: initial, agent, durationMs, subject }: Props & { call: ToolCallContent }) {
  const { t } = useI18n();
  const [argumentsOpen, setArgumentsOpen] = useState(false);
  const { block, result, loading, error } = useDeferredToolPayload(sessionId, call, initial, true);
  const command = isCommandToolName(block.toolName) && typeof block.input?.command === "string" ? block.input.command : undefined;
  const hasArguments = Object.keys(block.input ?? {}).some(key => !command || key !== "command");
  const output = useMemo(() => agent ? "" : toolResultText(result), [agent, result]);
  return <>
    {command ? <div>
      <h4 className={css.label}>{t("command.command")}</h4>
      <DetailText code value={command} />
    </div> : subject && <DetailText value={subject} />}
    {loading && <p className={css.notice} role="status">{t("chat.loadingLongMessage")}</p>}
    {error && <p className={css.notice} role="alert">{t("chat.flow.inChat")} · {error}</p>}
    {hasArguments && <div>
      <button type="button" className={css.disclosure} data-flow-arguments aria-expanded={argumentsOpen}
        onClick={() => setArgumentsOpen(!argumentsOpen)}>
        {t("chat.flow.arguments")}
        <AliIcon name={argumentsOpen ? "chevron-down" : "chevron-right"} size={14} />
      </button>
      {argumentsOpen && <DetailText code value={safeJson(block.input)} />}
    </div>}
    {agent ? <AgentActivity key={`${agent.agentId}:${agent.attempt}`} agent={agent} durationMs={durationMs} />
      : result && <div data-flow-output>
        <h4 className={css.label}>{t(command ? "command.output" : "session.toolResults")}</h4>
        {output && <DetailText code tail={Boolean(command)} value={output} />}
        {Array.isArray(result.content) && result.content.some(item => item.type === "image") ? <p className={css.notice}>{t("chat.flow.inChat")}</p>
          : !output && !loading && <p className={css.notice}>{t(result.isStreaming ? "command.waitingForOutput" : "chat.flow.empty")}</p>}
      </div>}
  </>;
}

export function FlowDetails(props: Props) {
  const { t } = useI18n();
  const { title, status, subject, text, call, result, sessionId, durationMs, onClose } = props;
  const agent = props.agent?.parentSessionId === sessionId ? props.agent : undefined;
  const body = !call && !agent && (text || toolResultText(result) || subject);
  return <aside aria-label={t("chat.flow.details")} data-flow-details className={css.inspector}>
    <div className={css.heading}>
      <span>{t("chat.flow.details")}</span>
      <button type="button" className={css.close} aria-label={t("chat.close")} onClick={onClose}><AliIcon name="close" size={16} /></button>
    </div>
    <div className={css.body}>
      <div>
        <h3 className={css.title}>{title}</h3>
        <div className={css.meta}>
          <span>{status}</span>
          {call && call.toolName !== title && <code>{call.toolName}</code>}
          {durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 && <span>
            <AliIcon name="timer" size={13} />{durationMs < 1000 ? Math.round(durationMs) + " ms" : formatStatusDuration(durationMs)}
          </span>}
        </div>
      </div>
      {call?.toolName === "computer_control" ? <ComputerStepCard block={call} result={result} active={props.active} />
        : call?.toolName === "browser" ? <>
        <p className={css.prose}>{subject}</p>
        {props.active && call.input?.action !== "wait_for_user"
          ? <BrowserFlowPreview sessionId={sessionId} toolCallId={call.toolCallId} /> : null}
      </> : call ? <ToolDetails {...props} call={call} agent={agent} /> :
        agent ? <AgentActivity agent={agent} durationMs={durationMs} /> :
        body && <div data-flow-output><DetailText value={body} code={Boolean(result)} /></div>}
    </div>
  </aside>;
}
