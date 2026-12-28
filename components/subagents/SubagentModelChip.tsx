import { formatSubagentModelName } from "./format";
import styles from "../SubagentTaskCard.module.css";

export function SubagentModelChip({ model, full = false }: { model?: string; full?: boolean }) {
  if (!model) return null;
  return (
    <span className={`${styles.chip} ${styles.chipMono}`} title={model}>
      {full ? model : formatSubagentModelName(model)}
    </span>
  );
}
