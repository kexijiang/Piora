"use client";

import { useEffect, useState } from "react";
import type { CompactProcessGroup } from "@/lib/compact-chat-history";
import { isCommandToolName } from "@/lib/command-execution";
import { toolActivityIcons, toolActivityKind } from "@/lib/tool-activity";
import { summarizeToolDisclosure } from "@/lib/tool-summary";
import { formatStatusDuration } from "@/lib/status-duration";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { ToolResultImages } from "./message-view/ToolResultImages";
import { ChatDisclosureTrigger, togglePreservingScroll } from "./ChatDisclosure";

export function CompactProcessSummary({ group, groupKey, onToggle, onInspectCommand }: { group: CompactProcessGroup; groupKey?: string; onToggle: () => void; onInspectCommand: (id: string) => void }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!group.active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [group.active]);
  const end = group.active ? Math.max(now, group.startedAt ?? now) : group.endedAt;
  const elapsed = group.startedAt !== undefined && end !== undefined ? Math.max(0, end - group.startedAt) : null;
  const description = Object.entries(group.activities).map(([kind, count]) => t(`chat.processActivity.${kind}` as "chat.processActivity.read", { count: count! })).join(" · ");
  return <section className={`compact-process-group${group.active ? " is-active" : ""}${group.attention ? " has-attention" : ""}`} data-process-group-key={groupKey}>
    <ChatDisclosureTrigger className="compact-process-toggle" expanded={group.expanded} disabled={group.attention && group.active} icon="activity"
      label={t(group.attention ? "chat.processAttention" : group.active ? "chat.processWorking" : "chat.processFinished")}
      description={description} metadata={[group.errorCount > 0 ? t("chat.processErrorCount", { count: group.errorCount }) : null, elapsed !== null ? formatStatusDuration(elapsed) : null].filter(Boolean).join(" · ") || undefined}
      title={t(group.attention ? "chat.processAttention" : group.expanded ? "chat.collapseProcess" : "chat.expandProcess")}
      onClick={(event) => togglePreservingScroll(event.currentTarget, onToggle, groupKey ? { groupKey } : undefined)} />
    {group.active && !group.expanded ? <div className="compact-process-preview" aria-label={t("chat.processPreview")}>
      {group.preview.map((step) => {
        const block = step.block;
        const command = block.type === "toolCall" && isCommandToolName(block.toolName);
        const computer = block.type === "toolCall" && block.toolName === "computer_control";
        const summary = block.type === "toolCall" ? summarizeToolDisclosure(block.toolName, block.input, undefined, t, locale) : undefined;
        const commandText = command ? String(block.input.command ?? "") : "";
        const detail = command ? undefined : summary?.subject ?? summary?.detail;
        const label = block.type === "thinking" ? t("i18n.thinking") : summary?.title ?? t("chat.processUpdate");
        return <div key={step.key} className={`compact-process-step is-${step.status}`}>
          <div className="compact-process-step-line">
            <AliIcon name={block.type === "thinking" ? "brain" : computer ? "desktop" : block.type === "toolCall" ? toolActivityIcons[toolActivityKind(block.toolName)] : "info"} size={14} />
            <span className="compact-process-step-label" title={commandText || label}>{label}</span>
            {detail ? <span className="compact-process-step-detail" title={detail}>{detail}</span> : null}
            {block.type === "toolCall" ? <span className="compact-process-step-status">{t(step.status === "running" ? "command.status.running" : step.status === "unknown" ? "chat.processUnknown" : step.status === "error" ? "command.status.failed" : computer ? "computerStep.received" : "chat.processStepDone")}</span> : null}
          </div>
          {command && block.type === "toolCall" && step.status === "running" ? <button type="button" className="compact-command-expand" onClick={(event) => {
            const anchor = event.currentTarget.closest<HTMLElement>(".compact-process-group")?.querySelector<HTMLElement>(".compact-process-toggle") ?? event.currentTarget;
            togglePreservingScroll(anchor, () => onInspectCommand(block.toolCallId), {
              ...(groupKey ? { groupKey } : {}),
              targetCommandId: block.toolCallId,
            });
          }}>{t("chat.processExpandLog")}</button> : null}
        </div>;
      })}
    </div> : null}
    {!group.expanded && group.images && <ToolResultImages images={group.images} />}
  </section>;
}
