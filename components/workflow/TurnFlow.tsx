"use client";

import { memo, useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import type { AgentPhase } from "@/lib/agent-phase";
import type { ResponseTaskTiming } from "@/lib/response-task-timing";
import type { AgentMessage } from "@/lib/types";
import { AliIcon } from "../AliIcon";
import { useFlowTurn } from "./useFlowTurn";
import { FlowCard, FlowInspector } from "./FlowCard";
import { FlowViewport } from "./FlowViewport";
import { projectTurnFlow } from "./turn-flow";
import { layoutFlow, type FlowBox } from "./flow-layout";
import styles from "./TurnFlow.module.css";

interface GraphProps {
  sessionId?: string;
  live?: AgentMessage | null;
  active: boolean;
  phase: string;
  agentPhase?: AgentPhase;
}
type Source = Parameters<typeof useFlowTurn>[0] & GraphProps & { timings?: ResponseTaskTiming[] };

function Graph({ flow, active, sessionId, live, phase, agentPhase }: GraphProps & {
  flow: ReturnType<typeof projectTurnFlow>;
}) {
  const marker = useId();
  const [selection, setSelection] = useState<string | null>(null);
  const toggle = useCallback((id: string) => setSelection(current => current === id ? null : id), []);
  const last = flow.steps.at(-1);
  const awaitingTools = last?.batch.some(node => !node.result || node.result.isStreaming);
  // Stream the assistant's visible text. Wait for the completed message to
  // materialize tool calls so partially generated arguments never look executed.
  const showLive = active && (live?.role === "assistant" || !awaitingTools && (!last || last.message.role === "user" || !!last.batch.length));
  const { preference: { size } } = useFontPreferences();
  const layout = useMemo(() => layoutFlow(flow.steps, showLive, size), [flow.steps, showLive, size]);
  const selected = layout.boxes.find(box => box.id === selection);
  const focus = selected && { x: selected.x + selected.width / 2, y: selected.y + selected.height / 2 };
  const running = agentPhase?.kind === "running_tools" ? agentPhase.tools : undefined;
  const motion = new Set<string>();
  function props(box: FlowBox) {
    const node = box.kind === "tool" ? box.node : null;
    const queued = Boolean(active && node && running?.length && !running.some(tool => tool.id === node.call.toolCallId));
    const current = active && (box.kind === "live" || (live?.role === "toolResult" && live.toolCallId === node?.call.toolCallId));
    return { box, sessionId, active, queued, live: current ? live : undefined, phase: box.kind === "live" ? phase : undefined };
  }
  const nodes = layout.boxes.map(box => {
    const card = props(box);
    if (box.kind === "live" || (box.kind === "tool" && active &&
      (box.node.result?.isStreaming || (!box.node.result && !card.queued)))) motion.add(box.id);
    return <FlowCard key={box.id} {...card} selected={box.id === selection} onSelect={toggle} />;
  });

  return <div className={styles.graph} onKeyDown={event => {
    if (event.key === "Escape" && selected) {
      event.preventDefault();
      event.stopPropagation();
      setSelection(null);
      event.currentTarget.querySelector<HTMLButtonElement>('[data-flow-kind][aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }}>
    <FlowViewport width={layout.width} height={layout.height} active={active} focus={focus}>
      <svg className={styles.edges} width={layout.width} height={layout.height} aria-hidden="true">
        <defs>
          <marker id={marker} markerWidth="6" markerHeight="6" refX="4" refY="3" orient="auto">
            <path d="M0 0L5 3L0 6Z" fill="context-stroke" />
          </marker>
        </defs>
        {layout.edges.map(edge => <path key={edge.from + ":" + edge.to} d={edge.path}
          className={motion.has(edge.to) ? styles.running : edge.from === selection || edge.to === selection ? styles.highlight : undefined}
          markerEnd={`url(#${marker})`} />)}
      </svg>
      {nodes}
    </FlowViewport>
    {selected && <div className={styles.detail}>
      <FlowInspector key={selected.id} {...props(selected)} onClose={() => setSelection(null)} />
    </div>}
  </div>;
}

const TurnOptions = memo(function TurnOptions({ options, clipped }: Pick<ReturnType<typeof useFlowTurn>, "options" | "clipped">) {
  const { t } = useI18n();
  return <>
    <option value="">{t("chat.flow.latest")}</option>
    {options.map((item, i) => <option key={item.key} value={item.key}>
      {clipped && !i ? t("chat.flow.fromStart") : t("chat.flow.previous", { count: clipped ? i : i + 1 })} · {item.label || t("chat.flow.user")}
    </option>)}
  </>;
});

function Workspace(props: Source) {
  const { t } = useI18n();
  const { selected, select, turn, options, more, loading, failed, clipped } = useFlowTurn(props);
  const flow = useMemo(() => projectTurnFlow(turn, props.sessionId), [turn, props.sessionId]);
  const active = !selected && props.active;
  const outcome = flow.promptId && props.timings?.find(item => item.idempotencyKey === flow.promptId)?.taskTiming.outcome;
  const status = active ? t("chat.flow.live") : outcome && outcome !== "completed" ? t(`chat.taskDuration.${outcome}`)
    : flow.stopReason === "aborted" ? t("subagent.interrupted")
    : flow.stopReason === "error" ? t("chat.taskDuration.failed") : t("chat.flow.end");
  return <>
    <div className={styles.toolbar}>
      {!loading && !failed && turn.length > 0 && <>
        <span className={styles.count}>{t("chat.flow.calls", { count: flow.count })}</span>
        <span className={styles.status} data-live={active}>{selected ? t("chat.flow.history") : status}</span>
      </>}
      {more && <button type="button" onClick={more}>{t("chat.flow.more")}</button>}
      {options.length > 0 && <label className={styles.picker}>
        <AliIcon name="history" size={14} />
        <select aria-label={t("chat.flow.choose")} value={selected} onChange={event => select(event.target.value)}>
          <TurnOptions options={options} clipped={clipped} />
        </select>
      </label>}
    </div>
    <section className={styles.panel} aria-label={t("chat.flow.title")}>
      {loading || failed || (!flow.steps.length && !active) ? <div className={styles.empty} role="status">
        {loading ? t("chat.loadingSession") : failed ? <>
          {t("chat.flow.unavailable")}
          <button type="button" onClick={() => select(selected)}>{t("common.retry")}</button>
        </> : t("chat.flow.noSteps")}
      </div> : <Graph key={selected || flow.promptId || props.entryIds[props.messages.length - turn.length] || "latest"}
        flow={flow} active={active} live={active ? props.live : null} phase={props.phase}
        sessionId={props.sessionId} agentPhase={props.agentPhase} />}
    </section>
  </>;
}

/** Keep the chat mounted at its measured size while inspecting the flow.
 * The composer, approvals, and stop control are shared by the two views. */
export function TurnFlow({ children, enabled, open, onChange, ...props }: Source & {
  children: ReactNode; enabled: boolean; open: boolean; onChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const visible = enabled && open;
  return <div className={enabled ? styles.wrap : styles.passthrough} data-turn-flow={enabled || undefined}>
    {enabled && <div className={styles.tabs}>
      <button type="button" aria-pressed={!open} onClick={() => onChange(false)}>
        <AliIcon name="chat-bubble" size={15} />{t("chat.flow.chat")}
      </button>
      <button type="button" aria-pressed={open} onClick={() => onChange(true)} data-flow-toggle>
        <AliIcon name="workflow" size={16} />{t("chat.flow.title")}
        {!open && props.active && <span aria-hidden="true" />}
      </button>
    </div>}
    <div className={enabled ? styles.chat : styles.passthrough} inert={visible} style={{ visibility: visible ? "hidden" : undefined }}>{children}</div>
    {visible && <Workspace key={props.sessionId ?? "new"} {...props} />}
  </div>;
}
