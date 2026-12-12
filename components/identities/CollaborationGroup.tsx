"use client";

import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { AssistantContentBlock, ToolCallContent, ToolResultMessage } from "@/lib/types";
import type { SubagentDetail } from "@/lib/subagent-types";
import { AliIcon } from "../AliIcon";
import { useIdentityText } from "./labels";
import css from "./IdentityPanel.module.css";

export function isNamedAssignment(block: AssistantContentBlock): block is ToolCallContent {
  return block.type === "toolCall" && block.toolName === "Agent" &&
    typeof block.input?.subagent_type === "string" && /^(?:expert:.+|@.+-[a-f0-9]{8})$/iu.test(block.input.subagent_type);
}

/** Keep the original per-tool controls inside a single disclosure. The group
 * belongs to one assistant message and never spans questions or other tools. */
export function CollaborationGroup({ blocks, results, children }: {
  blocks: AssistantContentBlock[];
  results?: Pick<ReadonlyMap<string, ToolResultMessage>, "get">;
  children: ReactNode;
}) {
  const { t, locale } = useI18n();
  const text = useIdentityText();
  const jobs = blocks.filter(isNamedAssignment).map(block => {
    const result = results?.get(block.toolCallId);
    const record = (result?.details as { subagent?: SubagentDetail } | undefined)?.subagent;
    const status = record?.status ?? (result?.isError ? "failed" : result ? "completed" : "running");
    const name = String(block.input.subagent_type).replace(/^@(.+)-[a-f0-9]{8}$/iu, "$1").replace(/^expert:/iu, "");
    return { name, status };
  });
  const complete = jobs.filter(job => job.status === "completed").length;
  const running = jobs.some(job => job.status === "running");
  const issue = jobs.find(job => job.status !== "completed" && job.status !== "running");
  const names = [...new Set(jobs.map(job => job.name))].join(locale === "zh-CN" ? "、" : ", ");
  return <details className={css.batch} data-collaboration-group={jobs.length}>
    <summary>
      <span className={css.batchIcon} data-state={issue ? "issue" : running ? "active" : "done"}>
        <AliIcon name={issue ? "error" : running ? "team" : "check"} size={15}/>
      </span>
      <strong>{issue ? t(`subagent.${issue.status}`) : running ? text("collaborating") : text("collaborated")}</strong>
      <span className={css.batchNames} title={names}>{names}</span>
      <span className={css.batchCount}>{complete} / {jobs.length}</span>
      <AliIcon name="chevron-right" size={13}/>
    </summary>
    <div className={css.batchCards}>{children}</div>
  </details>;
}
