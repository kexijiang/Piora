import { useI18n } from "@/hooks/useI18n";
import { workflowStages } from "@/lib/workflow/stages";
import type { WorkflowTodoStep } from "@/lib/workflow-types";
import styles from "./StepPipeline.module.css";

export function StepPipeline({ steps }: { steps: WorkflowTodoStep[] }) {
  const { t } = useI18n();
  return <ol className={styles.track} data-testid="step-pipeline">
    {workflowStages(steps).map(({ name, hint, status, steps: items }, index) => (
      <li key={items[0].id} data-status={status} className={styles.stage}
        aria-current={status === "in_progress" ? "step" : undefined}>
        <span className={styles.badge}>{t(`workflow.stage.${status}`)}</span>
        <strong>{index + 1}. {name ?? t("workflow.stage.untitled")}</strong>
        <ol>{items.map(item => <li key={item.id} data-status={item.status}>
          <span title={t(`workflow.stage.${item.status}`)} aria-label={t(`workflow.stage.${item.status}`)}>
            {item.status === "completed" ? "✓" : item.status === "in_progress" ? "●" : "○"}
          </span> {item.label}
        </li>)}</ol>
        {hint && <small>{hint}</small>}
      </li>
    ))}
  </ol>;
}
