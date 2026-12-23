"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { normalizeFilePathSlashes } from "@/lib/file-paths";
import { requestGitStatus } from "@/lib/git-status-client";
import { AliIcon } from "../AliIcon";
import { DirectoryPicker } from "../DirectoryPicker";
import styles from "./WorkspacePanel.module.css";

function pathKey(path: string) {
  const normalized = normalizeFilePathSlashes(path).replace(/\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function matchesReviewRoot(cwd: string, repositoryRoot?: string | null) {
  return Boolean(repositoryRoot && pathKey(cwd) === pathKey(repositoryRoot));
}

export function ReviewDirectory({ workspace, cwd, disabled, onSelect }: {
  workspace: string; cwd: string; disabled: boolean; onSelect: (path: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = async (path: string) => {
    if (checking || disabled) return;
    setError(null);
    if (matchesReviewRoot(path, workspace)) {
      setOpen(false);
      onSelect(workspace);
      return;
    }
    const key = pathKey(path);
    if (!key.startsWith(pathKey(workspace) + "/") || key.split("/").some(part => part === ".." || part === ".")) {
      setError(t("review.chooseNestedRepo"));
      return;
    }
    setChecking(true);
    try {
      const status = await requestGitStatus(path);
      // Git walks up from ordinary subfolders. Never silently switch to the
      // enclosing repository when the user picked a different directory.
      if (!status.isGitRepository || !matchesReviewRoot(path, status.repositoryRoot)) {
        setError(t("review.chooseNestedRepo"));
        return;
      }
      setOpen(false);
      onSelect(path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setChecking(false); }
  };
  return <div className={styles.reviewDirectory}>
    <button type="button" disabled={disabled} title={cwd} aria-label={t("review.chooseDirectory")}
      onClick={() => { setError(null); setOpen(true); }}>
      <AliIcon name="folder-open" size={14} /><span>{cwd}</span><AliIcon name="chevron-down" size={12} />
    </button>
    {cwd !== workspace && <button type="button" disabled={disabled} onClick={() => onSelect(workspace)}>{t("review.backToWorkspace")}</button>}
    {open && <DirectoryPicker initialPath={cwd} onCancel={() => setOpen(false)} onSelect={choose} busy={checking || disabled} error={error} />}
  </div>;
}
