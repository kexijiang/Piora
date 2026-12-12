"use client";
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RoomMemberUsageSummary } from "@/lib/room-types";
import { identityAction } from "./client";
import { useIdentityText } from "./labels";
import { AliIcon } from "../AliIcon";
import styles from "./IdentityPanel.module.css";

export function CollaboratorName({ type }: { type: string }) {
  const text = useIdentityText();
  const label = type.startsWith("expert:") ? type.slice(7) + " · " + text("temporary") : type.replace(/^@(.+)-[a-f0-9]{8}$/iu, "$1");
  return <span title={label} className={styles.assistantLabel}>{label}</span>;
}

export function SaveSpecialist({ sessionId, agentId }: { sessionId: string; agentId: string }) {
  const text = useIdentityText();
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  async function save() {
    setState("saving");
    try {
      await identityAction("specialist", { sessionId, agentId });
      setState("saved");
    } catch { setState("error"); }
  }
  return <div className={styles.keep} aria-live="polite">
    <button type="button" disabled={state === "saving" || state === "saved"} onClick={save}>
      <AliIcon name={state === "saved" ? "check" : "plus"} size={13}/>
      {text(state === "saved" ? "copied" : state === "saving" ? "working" : state === "error" ? "retry" : "copy")}
    </button>
    {state === "idle" ? <span>{text("expertHint")}</span> : state === "error" ? <span role="alert">{text("error")}</span> : null}
  </div>;
}
export function RoomDelegates({ member }: { member: RoomMemberUsageSummary }) {
  const { t } = useI18n();
  const text = useIdentityText();
  if (!member.collaborators?.length) return null;
  return <details className={styles.assignments}>
    <summary>{text("collaboratorUsage")} · {member.collaborators.length}</summary>
    {member.collaborators.slice().reverse().map(task => <div key={task.agentId} className={styles.assignment}>
      <strong><CollaboratorName type={task.agentType}/> · {t(`subagent.${task.status}`)}</strong>
      <div>{task.description}</div>
      <small>{t("roomUx.usageTokensShort", { tokens: task.totalTokens.toLocaleString() })} · {task.costUsd ? "$" + task.costUsd.toFixed(4) : text("unknownCost")}</small>
      {task.agentType.startsWith("expert:") && <SaveSpecialist sessionId={member.sessionId} agentId={task.agentId}/>}
    </div>)}
  </details>;
}
