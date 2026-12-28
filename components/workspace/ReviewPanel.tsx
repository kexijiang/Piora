"use client";
import { requestGitStatus } from "@/lib/git-status-client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { GitFileDiffResponse, GitStatusResponse } from "@/lib/git-types";
import { parseUnifiedDiff, type Hunk } from "@/lib/diff-parse";
import { buildPatchForHunk } from "@/lib/hunk-patch";
import { isCommitKeyboardShortcut } from "@/lib/review-keyboard";
import { CommitMessageGenerator } from "./CommitMessageGenerator";
import { DiffView } from "../DiffView";
import { AliIcon } from "../AliIcon";
import { requestConfirmation } from "../ConfirmDialog";
import { getFileIcon } from "../FileIcons";
import { ChangeList, toReviewPath, type ChangeGroup, type ChangeListItem } from "./ChangeList";
import { GitPushDialog } from "./GitPushDialog";
import { matchesReviewRoot, readReviewDirectory, ReviewDirectory, saveReviewDirectory } from "./ReviewDirectory";
import styles from "./WorkspacePanel.module.css";

interface Props {
  commitRequest?: number;
  cwd: string | null;
  refreshKey: number;
  onRefresh: () => void;
  onOpenFile: (path: string) => void;
}

type ReviewScope = "all" | ChangeGroup;
type DiffMode = "unified" | "split";
type GitBranchesState = { currentBranch: string | null; branches: string[] };

const EMPTY_STATUS: GitStatusResponse = { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 };

function createItems(status: GitStatusResponse): ChangeListItem[] {
  const staged: ChangeListItem[] = [];
  const unstaged: ChangeListItem[] = [];
  const untracked: ChangeListItem[] = [];
  for (const file of status.files) {
    if (file.indexStatus !== " " && file.indexStatus !== "?") staged.push({ key: `staged:${file.filePath}`, group: "staged", file });
    if (file.worktreeStatus === "?") untracked.push({ key: `untracked:${file.filePath}`, group: "untracked", file });
    else if (file.worktreeStatus !== " ") unstaged.push({ key: `unstaged:${file.filePath}`, group: "unstaged", file });
  }
  return [...staged, ...unstaged, ...untracked];
}

export function ReviewPanel(props: Props) {
  return <ReviewWorkspace key={props.cwd ?? "empty"} {...props} />;
}

function ReviewWorkspace(props: Props) {
  const [root, setRoot] = useState(() => readReviewDirectory(props.cwd));
  const selectDirectory = (path: string) => {
    if (props.cwd) saveReviewDirectory(props.cwd, path);
    setRoot(path);
  };
  return <ProjectReviewPanel key={root} {...props} cwd={root} workspace={props.cwd} changeRoot={selectDirectory}
    commitRequest={root === props.cwd ? props.commitRequest : undefined} />;
}

function ProjectReviewPanel({ cwd, workspace, changeRoot, refreshKey, onRefresh, onOpenFile, commitRequest }: Props & {
  workspace: string | null; changeRoot: (path: string) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<GitStatusResponse>(EMPTY_STATUS);
  const [diffs, setDiffs] = useState<Record<string, GitFileDiffResponse>>({});
  const [loadingDiffs, setLoadingDiffs] = useState<Set<string>>(() => new Set());
  const [loadingContextKeys, setLoadingContextKeys] = useState<Set<string>>(() => new Set());
  const [reviewedKeys, setReviewedKeys] = useState<Set<string>>(() => new Set());
  const [reviewedStorageRoot, setReviewedStorageRoot] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ReviewScope>("all");
  const [mode, setMode] = useState<DiffMode>("unified");
  const [branchState, setBranchState] = useState<GitBranchesState>({ currentBranch: null, branches: [] });
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [showCommit, setShowCommit] = useState(false);
  const [showPush, setShowPush] = useState(false);
  const [integration, setIntegration] = useState<"merge" | "rebase" | null>(null);
  const [showDivergenceActions, setShowDivergenceActions] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [recentMessages, setRecentMessages] = useState<string[]>([]);
  const [amend, setAmend] = useState(false);
  const [identityConfigured, setIdentityConfigured] = useState<boolean | null>(null);
  const [identityName, setIdentityName] = useState("");
  const [identityEmail, setIdentityEmail] = useState("");
  const commitMessageRef = useRef<HTMLTextAreaElement>(null);
  const focusedCommitRequest = useRef<number | undefined>(undefined);
  const diffsRef = useRef(diffs);
  const loadingDiffsRef = useRef(loadingDiffs);
  const diffGenerationRef = useRef(0);
  const statusRequestRef = useRef<AbortController | null>(null);
  const branchesRequestRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    statusRequestRef.current?.abort();
    branchesRequestRef.current?.abort();
    diffGenerationRef.current += 1;
  }, []);
  diffsRef.current = diffs;
  loadingDiffsRef.current = loadingDiffs;

  const items = useMemo(() => createItems(status), [status]);
  const filteredItems = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return items.filter((item) => (scope === "all" || item.group === scope)
      && (!needle || item.file.filePath.toLocaleLowerCase().includes(needle)));
  }, [items, query, scope]);
  const selectedItem = useMemo(
    () => filteredItems.find((item) => item.key === activeKey) ?? filteredItems[0] ?? null,
    [activeKey, filteredItems],
  );
  const selectedIndex = selectedItem ? filteredItems.findIndex((item) => item.key === selectedItem.key) : -1;
  const reviewedCount = useMemo(
    () => items.reduce((count, item) => count + Number(reviewedKeys.has(item.key)), 0),
    [items, reviewedKeys],
  );
  const stagedItems = useMemo(() => items.filter((item) => item.group === "staged"), [items]);
  const worktreeItems = useMemo(() => items.filter((item) => item.group !== "staged"), [items]);

  useEffect(() => {
    const prefill = (event: Event) => {
      const detail = (event as CustomEvent<{ cwd?: string | null; message?: string }>).detail;
      if (detail?.cwd !== cwd || !detail.message?.trim()) return;
      setCommitMessage(detail.message.trim());
      setShowCommit(true);
      requestAnimationFrame(() => commitMessageRef.current?.focus({ preventScroll: true }));
    };
    window.addEventListener("piora:prefill-commit-message", prefill);
    const focusCommit = () => {
      setShowCommit(true);
      requestAnimationFrame(() => commitMessageRef.current?.focus({ preventScroll: true }));
    };
    window.addEventListener("piora:focus-review-commit", focusCommit);
    return () => {
      window.removeEventListener("piora:prefill-commit-message", prefill);
      window.removeEventListener("piora:focus-review-commit", focusCommit);
    };
  }, [cwd]);

  useEffect(() => {
    if (commitRequest === undefined || focusedCommitRequest.current === commitRequest || loading || !status.isGitRepository) return;
    setShowCommit(true);
    const frame = requestAnimationFrame(() => {
      commitMessageRef.current?.focus({ preventScroll: true });
      focusedCommitRequest.current = commitRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [commitRequest, loading, status.isGitRepository]);

  const loadStatus = useCallback(async () => {
    statusRequestRef.current?.abort();
    const controller = new AbortController();
    statusRequestRef.current = controller;
    if (!cwd) { setStatus(EMPTY_STATUS); return; }
    setLoading(true); setError(null);
    try {
      const initial = await requestGitStatus(cwd, { signal: controller.signal });
      if (cwd !== workspace && !matchesReviewRoot(cwd, initial.repositoryRoot)) {
        setStatus(EMPTY_STATUS);
        setError(t("review.chooseNestedRepo"));
        return;
      }
      const data = initial.repositoryRoot && initial.repositoryRoot !== cwd
        ? await requestGitStatus(initial.repositoryRoot, { signal: controller.signal })
        : initial;
      diffGenerationRef.current += 1;
      setStatus(data);
      setDiffs({});
      setLoadingDiffs(new Set());
      setLoadingContextKeys(new Set());
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [cwd, workspace, t]);

  useEffect(() => { void loadStatus(); }, [loadStatus, refreshKey]);

  const loadBranches = useCallback(async () => {
    branchesRequestRef.current?.abort();
    const controller = new AbortController();
    branchesRequestRef.current = controller;
    if (!cwd) { setBranchState({ currentBranch: null, branches: [] }); return; }
    try {
      const response = await fetch(`/api/git/branches?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json() as GitBranchesState & { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (controller.signal.aborted) return;
      setBranchState(data);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [cwd]);

  useEffect(() => {
    if (!status.repositoryRoot) return;
    void loadBranches();
  }, [loadBranches, status.branch, status.repositoryRoot]);
  useEffect(() => {
    if (!status.repositoryRoot) return;
    let active = true;
    void fetch(`/api/git/identity?cwd=${encodeURIComponent(status.repositoryRoot)}`, { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as { name: string; email: string; configured: boolean } : null)
      .then((data) => { if (active && data) { setIdentityConfigured(data.configured); setIdentityName(data.name); setIdentityEmail(data.email); } })
      .catch((cause: unknown) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [status.repositoryRoot]);
  const draftKey = status.repositoryRoot && status.branch ? `piora:commit-draft:${status.repositoryRoot}:${status.branch}` : null;
  useEffect(() => {
    if (!draftKey || !status.repositoryRoot) return;
    try {
      setCommitMessage((current) => current || localStorage.getItem(draftKey) || "");
      const saved = JSON.parse(localStorage.getItem(`piora:commit-history:${status.repositoryRoot}`) || "[]") as unknown;
      setRecentMessages(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string").slice(0, 20) : []);
    } catch { setRecentMessages([]); }
  }, [draftKey, status.repositoryRoot]);
  useEffect(() => {
    if (draftKey) { try { localStorage.setItem(draftKey, commitMessage); } catch { /* Keep the in-memory draft. */ } }
  }, [draftKey, commitMessage]);

  const saveIdentity = async () => {
    if (!status.repositoryRoot || busy) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch("/api/git/identity", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: status.repositoryRoot, name: identityName, email: identityEmail }) });
      const data = await response.json() as { error?: string; configured?: boolean };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setIdentityConfigured(data.configured === true);
      setToast(t("review.identitySaved"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  const loadIntegration = useCallback(async () => {
    if (!status.repositoryRoot) return;
    try {
      const response = await fetch(`/api/git/sync?cwd=${encodeURIComponent(status.repositoryRoot)}`, { cache: "no-store" });
      const data = await response.json() as { integration?: "merge" | "rebase" | null };
      if (response.ok) setIntegration(data.integration ?? null);
    } catch { /* The next Git action will show a concrete error. */ }
  }, [status.repositoryRoot]);
  useEffect(() => { void loadIntegration(); }, [loadIntegration]);

  const sync = useCallback(async (action: "fetch" | "pull" | "continue" | "abort", mode: "ff-only" | "merge" | "rebase" = "ff-only") => {
    if (!status.repositoryRoot || busy) return;
    if (action === "abort" && !await requestConfirmation({
      title: t("review.abortSyncTitle"), message: t("review.abortSyncConfirm"), confirmLabel: t("review.abortSync"), tone: "danger",
    })) return;
    setBusy(true); setError(null);
    try {
      const remote = status.upstream?.split("/")[0] ?? "origin";
      const branch = status.upstream?.slice(remote.length + 1) || branchState.currentBranch || status.branch || "";
      const response = await fetch("/api/git/sync", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: status.repositoryRoot, action, remote, branch, mode }) });
      const data = await response.json() as { error?: string; code?: string; integration?: "merge" | "rebase" | null };
      if (!response.ok) {
        if (action === "pull" && mode === "ff-only" && data.code === "git_failed") setShowDivergenceActions(true);
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setIntegration(data.integration ?? null);
      setShowDivergenceActions(false);
      setToast(t(action === "fetch" ? "review.fetchDone" : action === "abort" ? "review.abortDone" : "review.syncDone"));
      onRefresh();
      window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } }));
      await loadStatus();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); void loadIntegration(); }
  }, [branchState.currentBranch, busy, cwd, loadIntegration, loadStatus, onRefresh, status.branch, status.repositoryRoot, status.upstream, t]);

  useEffect(() => {
    if (!status.repositoryRoot) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`piora:reviewed:${status.repositoryRoot}`) ?? "[]") as unknown;
      setReviewedKeys(new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []));
    } catch { setReviewedKeys(new Set()); }
    setReviewedStorageRoot(status.repositoryRoot);
  }, [status.repositoryRoot]);

  useEffect(() => {
    if (!status.repositoryRoot || reviewedStorageRoot !== status.repositoryRoot) return;
    localStorage.setItem(`piora:reviewed:${status.repositoryRoot}`, JSON.stringify([...reviewedKeys]));
  }, [reviewedKeys, reviewedStorageRoot, status.repositoryRoot]);

  useEffect(() => {
    if (!cwd) return;
    const missing = selectedItem
      && !diffsRef.current[selectedItem.key]
      && !loadingDiffsRef.current.has(selectedItem.key)
      ? [selectedItem]
      : [];
    if (missing.length === 0) return;
    const generation = diffGenerationRef.current;
    setLoadingDiffs((current) => new Set([...current, ...missing.map((item) => item.key)]));
    void Promise.all(missing.map(async (item) => {
      try {
        const response = await fetch(`/api/git/diff?cwd=${encodeURIComponent(status.repositoryRoot ?? cwd)}&path=${encodeURIComponent(item.file.filePath)}&scope=${item.group === "staged" ? "staged" : "worktree"}`, { cache: "no-store" });
        const data = await response.json() as GitFileDiffResponse & { error?: string };
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        if (generation === diffGenerationRef.current) setDiffs((current) => ({ ...current, [item.key]: data }));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setLoadingDiffs((current) => { const next = new Set(current); next.delete(item.key); return next; });
      }
    }));
  }, [cwd, selectedItem, status.repositoryRoot]);

  const expandContext = useCallback(async (item: ChangeListItem) => {
    if (!cwd || loadingContextKeys.has(item.key)) return;
    const generation = diffGenerationRef.current;
    setLoadingContextKeys((current) => new Set(current).add(item.key));
    setError(null);
    try {
      const response = await fetch(`/api/git/diff?cwd=${encodeURIComponent(status.repositoryRoot ?? cwd)}&path=${encodeURIComponent(item.file.filePath)}&scope=${item.group === "staged" ? "staged" : "worktree"}&context=all`, { cache: "no-store" });
      const data = await response.json() as GitFileDiffResponse & { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (generation === diffGenerationRef.current) {
        setDiffs((current) => ({ ...current, [item.key]: data }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingContextKeys((current) => { const next = new Set(current); next.delete(item.key); return next; });
    }
  }, [cwd, loadingContextKeys, status.repositoryRoot]);

  const mutate = useCallback(async (action: "stage" | "unstage" | "revert", targetItems: ChangeListItem[], options?: { hunk?: Hunk }) => {
    if (!cwd || targetItems.length === 0 || busy) return;
    const root = (typeof status.repositoryRoot === "string" ? status.repositoryRoot : (cwd ?? "")).replace(/\\/g, "/").replace(/\/$/, "");
    const relativePaths = [...new Set(targetItems.map((item) => {
      const rawPath = typeof item.file?.filePath === "string" ? item.file.filePath : "";
      const normalized = rawPath.replace(/\\/g, "/");
      return normalized.toLocaleLowerCase().startsWith(`${root.toLocaleLowerCase()}/`) ? normalized.slice(root.length + 1) : normalized;
    }).filter((path) => path.length > 0))];
    const gitCwd = status.repositoryRoot ?? cwd;
    const body: Record<string, unknown> = { cwd: gitCwd, paths: relativePaths };
    const itemDiff = targetItems.length === 1 ? diffs[targetItems[0].key] : undefined;
    if (action === "revert") {
      const changedLines = options?.hunk?.lines.filter((line) => line.kind === "added" || line.kind === "removed").length
        ?? (itemDiff?.patch ? parseUnifiedDiff(itemDiff.patch).lineCount : targetItems.reduce((sum, item) => sum + (item.file.additions ?? 0) + (item.file.deletions ?? 0), 0));
      if (!await requestConfirmation({
        title: t("review.revertTitle"),
        message: t("review.confirmRevert", { count: changedLines }),
        confirmLabel: t("review.revert"),
        tone: "danger",
      })) return;
    }
    if (action === "revert" || options?.hunk) {
      const hashResponse = await fetch("/api/git/diff-hash", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd: gitCwd, paths: relativePaths }) });
      const hashData = await hashResponse.json() as { diffHash?: string; error?: string };
      if (!hashResponse.ok || !hashData.diffHash) { setError(hashData.error || "Unable to verify diff"); return; }
      body.diffHash = hashData.diffHash;
      if (options?.hunk && itemDiff?.patch) body.patch = buildPatchForHunk(itemDiff.patch, options.hunk);
    }
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/git/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json() as { error?: string; stale?: boolean };
      if (!response.ok) throw new Error(data.stale ? t("review.stale") : data.error || `HTTP ${response.status}`);
      setToast(t(`review.${action}Done`));
      onRefresh();
      window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } }));
      await loadStatus();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }, [busy, cwd, diffs, loadStatus, onRefresh, status.repositoryRoot, t]);

  const commit = useCallback(async (pushAfterCommit = false) => {
    if (!cwd || busy) return;
    const resolvedMessage = commitMessage.trim();
    if (!resolvedMessage) { setError(t("review.commitMessageRequired")); return; }
    setBusy(true); setError(null);
    try {
      const response = await fetch("/api/git/commit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd: status.repositoryRoot ?? cwd, message: resolvedMessage, amend }) });
      const data = await response.json() as { sha?: string; error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      const shortSha = data.sha?.slice(0, 8) ?? "";
      if (status.repositoryRoot) {
        const next = [resolvedMessage, ...recentMessages.filter((item) => item !== resolvedMessage)].slice(0, 20);
        setRecentMessages(next);
        try { localStorage.setItem(`piora:commit-history:${status.repositoryRoot}`, JSON.stringify(next)); } catch { /* Commit has already succeeded. */ }
      }
      setToast(t("review.commitDone", { sha: shortSha }));
      setCommitMessage(""); setShowCommit(false);
      onRefresh(); window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } })); await loadStatus();
      if (pushAfterCommit) setShowPush(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }, [amend, busy, commitMessage, cwd, loadStatus, onRefresh, recentMessages, status.repositoryRoot, t]);

  const toggleReviewed = (key: string) => setReviewedKeys((current) => toggleSet(current, key));

  const switchBranch = useCallback(async (branch: string) => {
    if (!cwd || branch === branchState.currentBranch || switchingBranch) return;
    if (items.length > 0 && !await requestConfirmation({
      title: t("review.switchBranchTitle"),
      message: t("review.switchBranchConfirm", { branch }),
      confirmLabel: t("review.switchBranch"),
    })) return;
    setSwitchingBranch(branch);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/git/branches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, branch }),
      });
      const data = await response.json() as GitBranchesState & { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      branchesRequestRef.current?.abort();
      setBranchState(data);
      setToast(t("review.branchSwitched", { branch }));
      onRefresh();
      window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } }));
      await loadStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      setSwitchingBranch(null);
    }
  }, [branchState.currentBranch, cwd, items.length, loadStatus, onRefresh, switchingBranch, t]);

  const commitControl = <CommitControl
    repositoryRoot={status.repositoryRoot}
    open={showCommit}
    onOpenChange={setShowCommit}
    branch={branchState.currentBranch ?? status.branch ?? t("review.workingTree")}
    commitMessage={commitMessage}
    setCommitMessage={setCommitMessage}
    recentMessages={recentMessages}
    commitMessageRef={commitMessageRef}
    amend={amend}
    setAmend={setAmend}
    identityConfigured={identityConfigured}
    identityName={identityName}
    identityEmail={identityEmail}
    setIdentityName={setIdentityName}
    setIdentityEmail={setIdentityEmail}
    onSaveIdentity={() => void saveIdentity()}
    stagedCount={stagedItems.length}
    busy={busy}
    onCommit={(pushAfterCommit) => void commit(pushAfterCommit)}
    onPush={() => { setShowCommit(false); setShowPush(true); }}
    t={t}
  />;
  const pushDialog = showPush && cwd && status.repositoryRoot
    ? <GitPushDialog cwd={status.repositoryRoot} branch={branchState.currentBranch ?? status.branch ?? ""} upstream={status.upstream}
      onClose={() => setShowPush(false)} onPushed={() => {
        setToast(t("review.pushDone"));
        onRefresh();
        window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } }));
        void loadStatus();
      }} /> : null;

  const initializeRepository = async () => {
    if (!cwd || busy) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch("/api/git/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      window.dispatchEvent(new CustomEvent("piora:git-status-changed", { detail: { cwd } }));
      await loadStatus(); onRefresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  if (!cwd || !workspace) return <ReviewEmpty message={t("review.selectProject")} />;
  const directory = <ReviewDirectory workspace={workspace} cwd={cwd} disabled={busy || Boolean(switchingBranch)}
    onSelect={changeRoot} />;
  if (loading && status.files.length === 0) return <ReviewEmpty message={t("review.loading")} loading />;
  if (!status.isGitRepository) return <div className={styles.reviewRoot}>
    {directory}
    <ReviewEmpty message={error || t("review.notGit")} />
    {cwd === workspace && <footer className={styles.reviewFooter}><button type="button" disabled={busy} onClick={() => void initializeRepository()}>{t("review.initializeRepository")}</button></footer>}
  </div>;
  if (items.length === 0) return <div className={styles.reviewRoot}><div>{directory}<ReviewTopBar status={status} mode={mode} setMode={setMode} busy={busy} onRefresh={loadStatus} branches={branchState.branches} currentBranch={branchState.currentBranch} switchingBranch={switchingBranch} onSwitchBranch={switchBranch} onOpenCommit={() => setShowCommit((open) => !open)} reviewedCount={0} totalCount={0} t={t} onSync={sync} integration={integration} showDivergenceActions={showDivergenceActions} /></div><ReviewEmpty message={error || toast || t("review.clean")} />{commitControl}{pushDialog}</div>;

  const scopeCounts: Record<ReviewScope, number> = {
    all: items.length,
    staged: stagedItems.length,
    unstaged: items.filter((item) => item.group === "unstaged").length,
    untracked: items.filter((item) => item.group === "untracked").length,
  };
  const selectedDiff = selectedItem ? diffs[selectedItem.key] : undefined;
  const selectRelativeFile = (offset: number) => {
    const nextItem = filteredItems[selectedIndex + offset];
    if (nextItem) setActiveKey(nextItem.key);
  };

  return <div className={styles.reviewRoot} aria-busy={busy}>
    {pushDialog}
    <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
      {activeKey ? t("review.selectedChange", { path: items.find((item) => item.key === activeKey)?.file.filePath ?? "" }) : t("review.noSelectedChange")}
    </div>
    <div>{directory}
      <ReviewTopBar status={status} mode={mode} setMode={setMode} busy={busy} onRefresh={loadStatus} branches={branchState.branches} currentBranch={branchState.currentBranch} switchingBranch={switchingBranch} onSwitchBranch={switchBranch} t={t}
        onOpenCommit={() => setShowCommit((open) => !open)} reviewedCount={reviewedCount} totalCount={items.length} onSync={sync} integration={integration} showDivergenceActions={showDivergenceActions} />
    </div>

    <div className={styles.reviewWorkbench}>
      <aside className={styles.reviewNavigator} aria-label={t("review.changesTree")}>
        <div className={styles.reviewNavigatorSummary}>
          <div>
            <strong>{t("review.filesChanged", { count: items.length })}</strong>
            <span className={styles.lineStats}><span className={styles.additions}>+{status.additions}</span><span className={styles.deletions}>−{status.deletions}</span></span>
          </div>
          <div className={styles.reviewProgressRow}>
            <span>{t("review.progress", { reviewed: reviewedCount, total: items.length })}</span>
            <span>{Math.round((reviewedCount / Math.max(1, items.length)) * 100)}%</span>
          </div>
          <div className={styles.reviewProgressTrack} aria-hidden="true"><span style={{ width: `${(reviewedCount / Math.max(1, items.length)) * 100}%` }} /></div>
        </div>
        <div className={styles.reviewFilters}>
          <label className={styles.reviewSearch}>
            <AliIcon name="search" size={13} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("review.searchPlaceholder")} aria-label={t("review.searchPlaceholder")} />
            {query ? <button type="button" onClick={() => setQuery("")} aria-label={t("review.clearSearch")}><AliIcon name="close" size={12} /></button> : null}
          </label>
          <div className={styles.scopeTabs} role="group" aria-label={t("review.filterLabel")}>
            {(["all", "unstaged", "staged", "untracked"] as const).map((value) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => setScope(value)}>{t(`review.filter.${value}`)}<span>{scopeCounts[value]}</span></button>)}
          </div>
        </div>
        {filteredItems.length ? <ChangeList
          items={filteredItems}
          repositoryRoot={status.repositoryRoot ?? cwd}
          selectedKey={selectedItem?.key ?? null}
          busy={busy}
          onSelect={(item) => setActiveKey(item.key)}
          onToggleStage={(item) => void mutate(item.group === "staged" ? "unstage" : "stage", [item])}
        /> : <div className={styles.reviewNoResults}>{t("review.noMatches")}</div>}
      </aside>

      <main className={styles.reviewDetail} role="region" aria-label={t("review.diffRegion")}>
        {selectedItem ? <>
          <FileReviewHeader
            item={selectedItem}
            repositoryRoot={status.repositoryRoot ?? cwd}
            reviewed={reviewedKeys.has(selectedItem.key)}
            busy={busy}
            onReview={() => toggleReviewed(selectedItem.key)}
            onOpen={() => onOpenFile(selectedItem.file.filePath)}
            onStage={() => void mutate(selectedItem.group === "staged" ? "unstage" : "stage", [selectedItem])}
            onRevert={() => void mutate("revert", [selectedItem])}
            t={t}
          />
          <div className={styles.reviewDiffViewport}>
            {selectedDiff?.supported && selectedDiff.patch ? <DiffView className={styles.reviewDiff} patch={selectedDiff.patch} filePath={selectedItem.file.filePath} mode={mode} showFileHeader={false} totalLines={selectedDiff.totalLines} contextLoading={loadingContextKeys.has(selectedItem.key)} onExpandContext={() => void expandContext(selectedItem)} onOpenFile={(path) => onOpenFile(path)} hunkActions={(hunk) => <span className={styles.hunkActions} onClick={(event) => event.stopPropagation()}><button type="button" disabled={busy} onClick={() => void mutate(selectedItem.group === "staged" ? "unstage" : "stage", [selectedItem], { hunk })}>{selectedItem.group === "staged" ? t("review.unstageHunk") : t("review.stageHunk")}</button>{selectedItem.group !== "staged" ? <button type="button" className={styles.danger} disabled={busy} onClick={() => void mutate("revert", [selectedItem], { hunk })}>{t("review.revertHunk")}</button> : null}</span>} />
              : loadingDiffs.has(selectedItem.key) ? <ReviewFileLoading t={t} /> : <ReviewEmpty message={t("review.diffUnavailable")} compact />}
          </div>
          <div className={styles.reviewFileFooter}>
            <button type="button" disabled={selectedIndex <= 0} onClick={() => selectRelativeFile(-1)}><AliIcon name="arrowup" size={12} />{t("review.previousFile")}</button>
            <span>{t("review.filePosition", { current: selectedIndex + 1, total: filteredItems.length })}</span>
            <button type="button" className={reviewedKeys.has(selectedItem.key) ? styles.reviewedAction : undefined} aria-pressed={reviewedKeys.has(selectedItem.key)} onClick={() => toggleReviewed(selectedItem.key)}><AliIcon name="check" size={12} />{reviewedKeys.has(selectedItem.key) ? t("review.markUnreviewed") : t("review.markReviewed")}</button>
            <button type="button" disabled={selectedIndex >= filteredItems.length - 1} onClick={() => selectRelativeFile(1)}>{t("review.nextFile")}<AliIcon name="arrowdown" size={12} /></button>
          </div>
        </> : <ReviewEmpty message={t("review.noMatches")} />}
      </main>
    </div>

    {commitControl}
    <footer className={styles.reviewFooter}>
      <div className={styles.reviewFooterBar}>
        <span>{stagedItems.length ? t("review.readyToCommit", { count: stagedItems.length }) : t("review.nothingStaged")}</span>
        <div>
          {worktreeItems.length ? <button type="button" disabled={busy} onClick={() => void mutate("stage", worktreeItems)}>{t("review.stageAll")}</button> : null}
          <button className={styles.primaryAction} type="button" disabled={busy} onClick={() => { setShowCommit(true); requestAnimationFrame(() => commitMessageRef.current?.focus({ preventScroll: true })); }}><AliIcon name="check" size={13} />{t("review.commitOrPush")}</button>
        </div>
      </div>
      {error ? <div role="alert" className={styles.error}>{error}</div> : null}
      {toast ? <div role="status" className={styles.toast}>{toast}</div> : null}
    </footer>
  </div>;
}

function ReviewTopBar({ status, mode, setMode, busy, onRefresh, branches, currentBranch, switchingBranch, onSwitchBranch, onOpenCommit, reviewedCount, totalCount, onSync, integration, showDivergenceActions, t }: {
  status: GitStatusResponse;
  mode: DiffMode;
  setMode: (mode: DiffMode) => void;
  busy: boolean;
  onRefresh: () => void | Promise<void>;
  branches: string[];
  currentBranch: string | null;
  switchingBranch: string | null;
  onSwitchBranch: (branch: string) => void | Promise<void>;
  onOpenCommit: () => void;
  onSync: (action: "fetch" | "pull" | "continue" | "abort", mode?: "ff-only" | "merge" | "rebase") => Promise<void>;
  integration: "merge" | "rebase" | null;
  showDivergenceActions: boolean;
  reviewedCount: number;
  totalCount: number;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const branchPickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!branchMenuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!branchPickerRef.current?.contains(event.target as Node)) setBranchMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBranchMenuOpen(false);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [branchMenuOpen]);

  return <header className={styles.reviewToolbar}>
    <div ref={branchPickerRef} className={styles.branchPicker}>
      <button type="button" className={styles.reviewHeading} aria-haspopup="listbox" aria-expanded={branchMenuOpen} disabled={busy || branches.length === 0} onClick={() => setBranchMenuOpen((open) => !open)}>
        <span className={styles.branchBadge}><AliIcon name="branches" size={13} /></span>
        <span className={styles.reviewHeadingText}>
          <b>{switchingBranch ?? currentBranch ?? status.branch ?? t("review.workingTree")}</b>
          <small>{switchingBranch ? t("review.switchingBranch") : t("review.changes", { count: status.files.length })}</small>
        </span>
        <AliIcon name={branchMenuOpen ? "arrowup" : "arrowdown"} size={11} />
      </button>
      {branchMenuOpen ? <div className={styles.branchMenu} role="listbox" aria-label={t("review.branchMenu")}>
        {branches.map((branch) => <button key={branch} type="button" role="option" aria-selected={branch === currentBranch} onClick={() => { setBranchMenuOpen(false); void onSwitchBranch(branch); }}>
          <AliIcon name={branch === currentBranch ? "check" : "branches"} size={12} />
          <span>{branch}</span>
        </button>)}
      </div> : null}
    </div>
    <div className={styles.reviewToolbarActions}>
      {status.upstream ? <span title={status.upstream}>{status.upstream} ↑{status.ahead ?? 0} ↓{status.behind ?? 0}</span> : null}
      <button type="button" disabled={busy} onClick={() => void onSync("fetch")}>{t("review.fetch")}</button>
      {integration ? <>
        <button type="button" disabled={busy} onClick={() => void onSync("continue")}>{t("review.continueSync")}</button>
        <button type="button" disabled={busy} onClick={() => void onSync("abort")}>{t("review.abortSync")}</button>
      </> : <button type="button" disabled={busy || !status.upstream} onClick={() => void onSync("pull")}>{t("review.pull")}</button>}
      {showDivergenceActions && !integration ? <>
        <button type="button" disabled={busy} onClick={() => void onSync("pull", "merge")}>{t("review.pullMerge")}</button>
        <button type="button" disabled={busy} onClick={() => void onSync("pull", "rebase")}>{t("review.pullRebase")}</button>
      </> : null}
      {totalCount > 0 ? <span className={styles.reviewToolbarProgress}>{t("review.progress", { reviewed: reviewedCount, total: totalCount })}</span> : null}
      <div className={styles.reviewViewToggle} role="group" aria-label={t("review.viewMode")}>
        <button type="button" aria-pressed={mode === "unified"} onClick={() => setMode("unified")}>{t("review.view.unified")}</button>
        <button type="button" aria-pressed={mode === "split"} onClick={() => setMode("split")}>{t("review.view.split")}</button>
      </div>
      <button type="button" className={styles.iconAction} onClick={() => void onRefresh()} disabled={busy} title={t("review.refresh")} aria-label={t("review.refresh")}><AliIcon name="reload" size={14} /></button>
      <button type="button" className={styles.commitTrigger} disabled={busy} onClick={onOpenCommit}><AliIcon name="git-commit" size={13} />{t("review.commitOrPush")}</button>
    </div>
  </header>;
}

function CommitControl({
  repositoryRoot,
  open,
  onOpenChange,
  branch,
  commitMessage,
  setCommitMessage,
  recentMessages,
  commitMessageRef,
  amend,
  setAmend,
  identityConfigured,
  identityName,
  identityEmail,
  setIdentityName,
  setIdentityEmail,
  onSaveIdentity,
  stagedCount,
  busy,
  onCommit,
  onPush,
  t,
}: {
  repositoryRoot: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branch: string;
  commitMessage: string;
  setCommitMessage: (message: string) => void;
  recentMessages: string[];
  commitMessageRef: RefObject<HTMLTextAreaElement | null>;
  amend: boolean;
  setAmend: (amend: boolean) => void;
  identityConfigured: boolean | null;
  identityName: string;
  identityEmail: string;
  setIdentityName: (name: string) => void;
  setIdentityEmail: (email: string) => void;
  onSaveIdentity: () => void;
  stagedCount: number;
  busy: boolean;
  onCommit: (pushAfterCommit: boolean) => void;
  onPush: () => void;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const canCommit = identityConfigured !== false && commitMessage.trim().length > 0 && (stagedCount > 0 || amend);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onOpenChange, open]);

  if (!open) return null;
  return <section className={styles.commitDock} role="region" aria-label={t("review.commitOrPush")}>
    <div className={styles.commitPopover}>
      <div className={styles.commitBranch}><AliIcon name="branches" size={12} /><b>{branch}</b><button type="button" onClick={() => onOpenChange(false)} aria-label={t("review.closeCommit")}>×</button></div>
      <textarea ref={commitMessageRef} value={commitMessage} onChange={(event) => setCommitMessage(event.target.value)} onKeyDown={(event) => {
        if (!isCommitKeyboardShortcut(event.nativeEvent) || !canCommit) return;
        event.preventDefault();
        onCommit(false);
      }} placeholder={t("review.commitMessagePlaceholder")} aria-label={t("review.commitMessage")} aria-describedby="review-commit-shortcut" rows={4} />
      <span id="review-commit-shortcut" className={styles.srOnly}>{t("review.commitShortcut")}</span>
      {repositoryRoot && <CommitMessageGenerator key={branch} cwd={repositoryRoot} stagedCount={stagedCount}
        busy={busy} draft={commitMessage} onApply={message => {
          setCommitMessage(message);
          commitMessageRef.current?.focus({ preventScroll: true });
        }} />}
      {recentMessages.length ? <select value="" onChange={(event) => setCommitMessage(event.target.value)} aria-label={t("review.recentCommitMessages")}>
        <option value="">{t("review.recentCommitMessages")}</option>
        {recentMessages.map((message) => <option key={message} value={message}>{message.slice(0, 80)}</option>)}
      </select> : null}
      {identityConfigured === false ? <div className={styles.commitIdentity}>
        <strong>{t("review.identityRequired")}</strong>
        <input value={identityName} onChange={(event) => setIdentityName(event.target.value)} placeholder={t("review.gitName")} aria-label={t("review.gitName")} />
        <input value={identityEmail} onChange={(event) => setIdentityEmail(event.target.value)} placeholder={t("review.gitEmail")} aria-label={t("review.gitEmail")} />
        <button type="button" disabled={busy || !identityName.trim() || !identityEmail.trim()} onClick={onSaveIdentity}>{t("review.saveIdentity")}</button>
      </div> : null}
      <span className={styles.commitStats}>{t("review.commitPreview", { count: stagedCount })}</span>
      <label className={styles.amendToggle}><input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />{t("review.amend")}</label>
      <div className={styles.commitMenuActions}>
        <button type="button" disabled={busy || !canCommit} aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => onCommit(false)}><AliIcon name="check" size={13} />{t("review.commitOnly")}<kbd>Ctrl+↵</kbd></button>
        <button type="button" disabled={busy || !canCommit} onClick={() => onCommit(true)}><AliIcon name="cloud-upload" size={13} />{t("review.commitAndPush")}</button>
        <button type="button" disabled={busy} onClick={onPush}><AliIcon name="upload" size={13} />{t("review.pushOnly")}</button>
      </div>
    </div>
  </section>;
}

function FileReviewHeader({ item, repositoryRoot, reviewed, busy, onReview, onOpen, onStage, onRevert, t }: { item: ChangeListItem; repositoryRoot: string; reviewed: boolean; busy: boolean; onReview: () => void; onOpen: () => void; onStage: () => void; onRevert: () => void; t: ReturnType<typeof useI18n>["t"] }) {
  const { name, parent } = splitPath(toReviewPath(item.file.filePath, repositoryRoot));
  return <header className={styles.reviewFileHeader}>
    <span className={styles.reviewFileIcon}>{getFileIcon(name, 14)}</span>
    <div className={styles.reviewFileIdentity} title={item.file.filePath}><b>{name}</b>{parent ? <small>{parent}/</small> : null}</div>
    <span className={styles.fileGroupBadge} data-group={item.group}>{t(`review.group.${item.group}`)}</span>
    <span className={styles.lineStats}><span className={styles.additions}>+{item.file.additions ?? 0}</span><span className={styles.deletions}>-{item.file.deletions ?? 0}</span></span>
    <div className={styles.fileActions}>
      <button type="button" className={`${styles.reviewCheck} ${reviewed ? styles.reviewCheckDone : ""}`} onClick={onReview} title={reviewed ? t("review.markUnreviewed") : t("review.markReviewed")} aria-label={reviewed ? t("review.markUnreviewed") : t("review.markReviewed")} aria-pressed={reviewed}><AliIcon name="check" size={11} /></button>
      <button type="button" disabled={busy} onClick={onStage} title={item.group === "staged" ? t("review.unstage") : t("review.stage")} aria-label={item.group === "staged" ? t("review.unstage") : t("review.stage")}><AliIcon name={item.group === "staged" ? "minus" : "plus"} size={13} /></button>
      {item.group !== "staged" ? <button type="button" className={styles.danger} disabled={busy} onClick={onRevert} title={t("review.revert")} aria-label={t("review.revert")}><AliIcon name="history" size={13} /></button> : null}
      <button type="button" className={styles.openFileAction} onClick={onOpen} title={t("diff.openFile")} aria-label={t("diff.openFile")}><AliIcon name="external-link" size={13} /></button>
    </div>
  </header>;
}

function ReviewFileLoading({ t }: { t: ReturnType<typeof useI18n>["t"] }) {
  return <div className={styles.reviewFileLoading}><AliIcon name="reload" size={14} /><span>{t("review.loadingDiff")}</span></div>;
}

function ReviewEmpty({ message, loading = false, compact = false }: { message: string; loading?: boolean; compact?: boolean }) {
  if (loading) return <div className={styles.reviewLoading} role="status">
    <span className={styles.reviewLoadingSpinner} aria-hidden="true"><AliIcon name="reload" size={14} /></span>
    <span>{message}</span>
  </div>;
  return <div className={`${styles.reviewEmpty} ${compact ? styles.reviewEmptyCompact : ""}`}>
    <span className={styles.emptyIcon} aria-hidden="true"><AliIcon name="diff" size={17} /></span>
    <span>{message}</span>
  </div>;
}

function splitPath(path: string): { name: string; parent: string } {
  const parts = path.replace(/\\/g, "/").split("/");
  const name = parts.pop() ?? path;
  const parentParts = parts.filter(Boolean);
  return { name, parent: parentParts.length > 2 ? `…/${parentParts.slice(-2).join("/")}` : parentParts.join("/") };
}

function toggleSet(current: Set<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}
