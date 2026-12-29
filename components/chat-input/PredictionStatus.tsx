import type { useInputPrediction } from "@/hooks/useInputPrediction";
import { useI18n } from "@/hooks/useI18n";
import styles from "../ReplySuggestionBar.module.css";

export function PredictionStatus({ status, retry }: Pick<ReturnType<typeof useInputPrediction>, "status" | "retry">) {
  const { t } = useI18n();
  if (!status) return null;
  return <div role="status" className={styles.extractionStatus}>
    <span>{t("prediction." + status)}</span>
    {retry && <button type="button" className={styles.action} onClick={retry}>{t("prediction.retry")}</button>}
  </div>;
}
