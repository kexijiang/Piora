"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import { fileCapabilities, type FileAccess } from "@/lib/file-types";
import { getFileApiUrl, getRelativeFilePath } from "@/lib/file-paths";
import { failureMessage, openFileWithSystemDefaultApp, previewFailure, revealFile } from "@/lib/file-preview/open-linked-file";
import { AliIcon } from "../AliIcon";
import { DownloadLink, formatSize, type FileViewerProps } from "./shared";
import styles from "./PreviewShell.module.css";

type Target = Pick<FileViewerProps, "filePath" | "sourceSessionId" | "active">;
type Metadata = { access: FileAccess; size: number; mime: string; version: number };

export function PreviewActions({ filePath, sourceSessionId, active = true, access, automatic }: Target & {
  access: FileAccess; automatic?: RefObject<boolean>;
}) {
  const { t } = useI18n();
  const actions = fileCapabilities(filePath, access);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const run = useCallback(async (reveal: boolean) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus("");
    const outcome = await (reveal ? revealFile : openFileWithSystemDefaultApp)({
      filePath, sessionId: sourceSessionId, desktop: window.piDesktop, signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if (outcome.kind === "external-failed") {
      if (outcome.reason === "executable") setBlocked(true);
      setStatus(failureMessage[outcome.reason]);
    } else if (!reveal) setStatus("files.openedWithDefaultAppTitle");
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    if (!active) return;
    setBusy(false);
    // Preserve the existing handoff for an unsupported file opened from the tree.
    const timer = automatic && access === "workspace" && !automatic.current && window.piDesktop ? setTimeout(() => {
      automatic.current = true;
      void run(!actions.canSystemOpen);
    }, 0) : undefined;
    return () => {
      clearTimeout(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [active, automatic, access, actions.canSystemOpen, run]);

  const external = t("files.openWithDefaultApp");
  const reveal = t("chatContext.reveal");
  return <>
    {actions.canSystemOpen && !blocked && window.piDesktop?.openPath &&
      <button type="button" className="file-viewer-icon-button" disabled={busy} title={external} aria-label={external}
        onClick={() => void run(false)}><AliIcon name="export" size={15} /></button>}
    {actions.canReveal && (access !== "reference" || sourceSessionId) && window.piDesktop?.revealPath &&
      <button type="button" className="file-viewer-icon-button" disabled={busy} title={reveal} aria-label={reveal}
        onClick={() => void run(true)}><AliIcon name="folder-open" size={15} /></button>}
    {actions.canDownload && !blocked && <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />}
    {status && <span role="status" className={styles.feedback}>{t(status)}</span>}
  </>;
}

export function PreviewMessage({ message }: { message: string }) {
  const { t } = useI18n();
  return <div className={styles.message} role="status">{t(message)}</div>;
}

export function PreviewShell({ filePath, cwd, sourceSessionId, active = true, automatic, watch = false, children }: FileViewerProps & {
  automatic?: boolean;
  watch?: boolean;
  children: (meta: Metadata) => ReactNode;
}) {
  const { t } = useI18n();
  const attempted = useRef(false);
  const [watching, setWatching] = useState(false);
  const [meta, setMeta] = useState<Metadata>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active) return;
    let events: EventSource | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setMeta(undefined);
    setWatching(false);
    void fetch(getFileApiUrl(filePath, "meta", sourceSessionId), { cache: "no-store", redirect: "error", signal })
      .then(async response => {
        const body = await response.json().catch(() => null);
        if (signal.aborted) return;
        if (!response.ok || !body) {
          setError(previewFailure(response.status, body?.code));
          return;
        }
        setMeta({ access: body.access === "workspace" ? "workspace" : "reference", size: body.size, mime: body.mime, version: 0 });
        if (!watch) return;
        events = new EventSource(getFileApiUrl(filePath, "watch", sourceSessionId));
        events.addEventListener("connected", () => setWatching(true));
        events.addEventListener("error", () => setWatching(false));
        events.addEventListener("change", event => {
          if (signal.aborted) return;
          let size: number | undefined;
          try { size = JSON.parse((event as MessageEvent).data).size; } catch { /* Reload on a bare change. */ }
          setMeta(current => current && ({ ...current, size: size ?? current.size, version: current.version + 1 }));
        });
      })
      .catch(() => { if (!signal.aborted) setError("fileReference.unavailable"); });
    return () => {
      controller.abort();
      events?.close();
    };
  }, [active, filePath, sourceSessionId, watch]);

  if (!active) return null;
  if (!meta) return <PreviewMessage message={error || "i18n.loading"} />;
  return <div className={styles.shell}>
    <div className={styles.toolbar}>
      <span className={styles.path} title={filePath}>{getRelativeFilePath(filePath, cwd)}</span>
      <span>{formatSize(meta.size)}</span>
      <span>{t(automatic === undefined ? "fileEditor.readOnlyTitle" : "files.fileOptions")}</span>
      {watch && <span title={t(watching ? "i18n.liveSync" : "i18n.notWatching")}
        style={{ color: watching ? "var(--accent)" : "var(--text-dim)" }}>●</span>}
      <PreviewActions filePath={filePath} sourceSessionId={sourceSessionId} access={meta.access} automatic={automatic ? attempted : undefined} />
    </div>
    {meta.access === "reference" && <div className={styles.notice}>{t("files.referenceOnly")}</div>}
    {children(meta)}
  </div>;
}
