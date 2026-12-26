"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { PromptFileChanges } from "@/lib/prompt-file-changes";
import { AliIcon } from "../AliIcon";
import styles from "./RunChangesSummary.module.css";

export function RunChangesSummary({ snapshot, expanded, onToggle }: {
  snapshot: PromptFileChanges;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const dismissalKey = `piora-run-changes-dismissed:${snapshot.sessionId}`;
  const [dismissed, setDismissed] = useState(() => {
    try { return window.sessionStorage.getItem(dismissalKey) === snapshot.runId; }
    catch { return false; }
  });
  if (dismissed || !snapshot.uncheckedCount || snapshot.uncheckedCount < 1) return null;
  const totals = snapshot.files.reduce((total, file) => ({
    additions: total.additions + (file.additions ?? 0),
    deletions: total.deletions + (file.deletions ?? 0),
  }), { additions: 0, deletions: 0 });
  const unavailable = snapshot.files.filter((file) => file.unavailableReason).length;
  const pending = snapshot.files.filter((file) => file.diffOnDemand && !file.unavailableReason).length;
  const labels = snapshot.files.length
    ? [t(snapshot.files.length === 1 ? "files.runChangedFile" : "files.runChangedFiles", { count: snapshot.files.length })]
    : [t("files.thisRun")];
  if (pending || unavailable) {
    labels.push(t("files.runDiffCountViewable", { count: snapshot.files.length - pending - unavailable }));
    if (pending) labels.push(t("files.runDiffCountPending", { count: pending }));
    if (unavailable) labels.push(t("files.runDiffCountUnavailable", { count: unavailable }));
  }
  labels.push(t("files.runUnchecked", { count: snapshot.uncheckedCount }));
  const label = labels.join(" · ");
  const actionLabel = t(expanded ? "files.closeRunChanges" : "files.openRunChanges");

  const stats = [
    totals.additions > 0 ? `+${totals.additions}` : "",
    totals.deletions > 0 ? `−${totals.deletions}` : "",
  ].filter(Boolean).join(" ");
  const details = stats ? `${label}\n${t("files.runTextStats")} ${stats}` : label;
  return <div className={styles.wrapper} data-run-changes-summary>
    <button type="button" className={styles.summary} aria-expanded={expanded}
      aria-label={label} title={`${actionLabel}\n${details}`} onClick={onToggle}>
      <span className={styles.prefix}>{t("files.thisRun")} · </span>
      {t("files.runUnchecked", { count: snapshot.uncheckedCount })}
    </button>
    <button type="button" className={styles.dismiss} title={t("files.dismissRunChanges")} aria-label={t("files.dismissRunChanges")}
      onClick={() => {
        setDismissed(true);
        try { window.sessionStorage.setItem(dismissalKey, snapshot.runId); } catch { /* local session ends on reload */ }
      }}><AliIcon name="close" size={13} /></button>
  </div>;
}
