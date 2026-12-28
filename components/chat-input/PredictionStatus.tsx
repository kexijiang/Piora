import type { useInputPrediction } from "@/hooks/useInputPrediction";
import { useI18n } from "@/hooks/useI18n";
import styles from "../ReplySuggestionBar.module.css";

export function PredictionStatus({ status, retry }: Pick<ReturnType<typeof useInputPrediction>, "status" | "retry">) {
  const { t } = useI18n();
  if (!status) return null;
  const loading = status === "loading";
  return <div role="status" aria-busy={loading} className={styles.extractionStatus}>
    {loading && <span aria-hidden="true" className="compaction-progress-spinner" />}
    <span>{t("prediction." + status)}</span>
    {!loading && <button type="button" className={styles.action} onClick={retry}>{t("prediction.retry")}</button>}
  </div>;
}
