import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { CustomMessage } from "@/lib/types";
import { completionSummaries } from "@/lib/background-tasks/completion-display";
import { getMessageText } from "./shared";
import { ChatDisclosure } from "../ChatDisclosure";
import { useVirtualRowToggle } from "../VirtualRowState";

export function BackgroundCompletion({ message, actions }: { message: CustomMessage; actions?: ReactNode }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useVirtualRowToggle("background-completion");
  const raw = getMessageText(message.content);
  const tasks = completionSummaries(message.details, raw);
  return <div className="message-row" data-background-completion>
    <ChatDisclosure icon="terminal" expanded={expanded} onExpandedChange={setExpanded}
      label={t("activity.backgroundTasks")}
      description={tasks.map((task, index) => <span key={index} title={task.title}>
        {index > 0 && " · "}{task.title && task.title + " · "}
        {t(`backgroundTask.status.${task.status}`)}
        {task.exitCode !== undefined && " · " + t("backgroundTask.meta.exitCode") + " " + task.exitCode}
      </span>)}>
      <pre className="tool-result-output">{raw}</pre>
    </ChatDisclosure>
    <div className="message-hover-actions">{actions}</div>
  </div>;
}
