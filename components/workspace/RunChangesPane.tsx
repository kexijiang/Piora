"use client";

import { memo, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "./WorkspacePanel.module.css";
import type { PromptFileChanges } from "@/lib/prompt-file-changes";

interface RunChangesPaneProps {
  runChanges: PromptFileChanges | null;
  selectedRunFilePath?: string;
  fileNavMode: "tree" | "run";
  onFileNavModeChange: (mode: "tree" | "run") => void;
  onOpenReview: () => void;
  onSelectRunFile: (path: string) => void;
  children: ReactNode;
}

function formatRunFileDisplay(filePath: string, cwd?: string): { name: string; directory: string | null } {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const segments = normalizedPath.split("/");
  const name = segments.pop() ?? filePath;
  const fullDir = segments.join("/");
  if (!cwd) {
    return { name, directory: null };
  }
  const normalizedCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const comparablePath = normalizedPath.toLowerCase();
  const comparableCwd = normalizedCwd.toLowerCase();
  if (comparablePath.startsWith(`${comparableCwd}/`)) {
    const relative = normalizedPath.slice(normalizedCwd.length + 1);
    const slash = relative.lastIndexOf("/");
    return { name, directory: slash > 0 ? relative.slice(0, slash) : null };
  }
  return { name, directory: fullDir || null };
}

function UnconfirmedPaths({ snapshot }: { snapshot: PromptFileChanges }) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(0);
  const paths = snapshot.uncheckedPaths ?? [];
  const count = snapshot.uncheckedCount ?? paths.length;
  const label = count ? t(count === 1 ? "files.runUncheckedOne" : "files.runUnchecked", { count }) : null;
  const limitMessage = snapshot.scanSummary && t(snapshot.scanSummary.reason === "budget_exhausted" ? "files.runBudgetSummary" : "files.runScanSummary", { count: snapshot.scanSummary.checked });
  if (!paths.length) return <div className={styles.runNotice}>{label && <div>{label}</div>}{limitMessage || t("files.runPartial")}</div>;
  return <>{limitMessage && <div className={styles.runNotice}>{limitMessage}</div>}<details className={styles.runNotice} onToggle={event => setLimit(event.currentTarget.open ? 50 : 0)}>
    <summary>{label}</summary>
    <ul>{paths.slice(0, limit).map(({ path, reason }) => {
      const { directory, name } = formatRunFileDisplay(path, snapshot.cwd);
      return <li key={path}><span title={path}>{directory ? directory + "/" + name : name}</span>
        <span>{t(`files.runUncheckedReason.${reason}`)}</span></li>;
    })}</ul>
    {limit < paths.length && <button type="button" onClick={() => setLimit(n => n + 50)}>{t("files.runMorePaths")}</button>}
  </details></>;
}

export const RunChangesPane = memo(function RunChangesPane({
  runChanges,
  selectedRunFilePath,
  fileNavMode,
  onFileNavModeChange,
  onOpenReview,
  onSelectRunFile,
  children,
}: RunChangesPaneProps) {
  const { t } = useI18n();

  return <>
    <div className={styles.fileNavigatorTabs} role="tablist" aria-label={t("files.navigator")}>
      <button type="button" role="tab" aria-selected={fileNavMode === "tree"} onClick={() => onFileNavModeChange("tree")}>{t("files.explorer")}</button>
      <button type="button" role="tab" aria-selected={fileNavMode === "run"} onClick={() => onFileNavModeChange("run")}>{t("files.thisRun")}{runChanges?.files.length ? ` ${runChanges.files.length}` : ""}</button>
    </div>
    <div className={styles.fileNavigatorBody} hidden={fileNavMode !== "tree"} style={{ flex: 1, minHeight: 0, overflow: "auto", display: fileNavMode === "tree" ? undefined : "none" }}>{children}</div>
    <div className={styles.fileNavigatorBody} hidden={fileNavMode !== "run"} style={{ flex: 1, minHeight: 0, overflow: "auto", display: fileNavMode === "run" ? undefined : "none" }}>
      <div className={styles.runSummary}>
        <span title={runChanges ? t("files.runScope") : undefined}>{runChanges?.status === "running" ? t("files.runRunning") : runChanges?.status === "aborted" ? t("files.runAborted") : runChanges?.status === "error" ? t("files.runError") : runChanges?.status === "unavailable" ? t("files.runUnavailable") : t("files.thisRun")}</span>
        <button type="button" onClick={onOpenReview}>{t("files.reviewAll")}</button>
      </div>
      {runChanges && (runChanges.partial || !!runChanges.uncheckedCount) &&
        <UnconfirmedPaths key={runChanges.runId} snapshot={runChanges} />}
      {runChanges?.files.length ? runChanges.files.map((file) => {
        const { name, directory } = formatRunFileDisplay(file.path, runChanges.cwd);
        const hasLineStats = (file.additions ?? 0) > 0 || (file.deletions ?? 0) > 0;
        const unavailableText = file.unavailableReason ? t(`files.runDiffReason.${file.unavailableReason}`) : undefined;
        const rowTitle = unavailableText ? `${file.path}\n${unavailableText}` : file.path;
        return (
          <button key={file.path} className={styles.runFile} type="button" title={rowTitle}
            aria-current={selectedRunFilePath === file.path || undefined} onClick={() => onSelectRunFile(file.path)}>
            <AliIcon name="file" size={14} />
            <span className={styles.runFileCopy}>
              <span className={styles.runFileName}>{name}</span>
              {directory ? <span className={styles.runFileDir}>{directory}</span> : null}
            </span>
            {file.unavailableReason ? (
              <span className={styles.runFileBadge} title={unavailableText}>{t("files.runNoDiffBadge")}</span>
            ) : file.diffOnDemand ? (
              <span className={styles.runFileBadge}>{t("files.runOnDemandDiff")}</span>
            ) : hasLineStats ? (
              <span className={styles.runFileStats}>
                {(file.additions ?? 0) > 0 ? <span className={styles.additions}>+{file.additions}</span> : null}
                {(file.deletions ?? 0) > 0 ? <span className={styles.deletions}>−{file.deletions}</span> : null}
              </span>
            ) : null}
            <small>{t(`files.run.${file.kind}`)}</small>
          </button>
        );
      }) : <div className={styles.runEmpty}>{!runChanges ? t("files.runNever") : runChanges.status === "running" ? t("files.runPending") : runChanges.status === "unavailable" ? t("files.runUnavailable") : runChanges.partial ? t("files.runNoConfirmedChanges") : t("files.runEmpty")}</div>}
    </div>
  </>;
});
