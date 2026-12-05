"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { buildFileMetaUrl, openFileWithSystemDefaultApp } from "@/lib/file-preview/open-linked-file";
import { canOpenWithSystemDefaultApp } from "@/lib/file-types";
import { DownloadLink, type FileViewerProps } from "./shared";

interface UnsupportedFileViewerProps extends FileViewerProps {
  onTryBuiltIn?: () => void;
  builtInAttempted?: boolean;
}

/**
 * Hand off safe unsupported files to the OS default app after verifying the
 * server allow-list; never auto-execute executable formats or bypass security.
 */
export function UnsupportedFileViewer({
  filePath,
  sourceSessionId,
  active = true,
  onTryBuiltIn,
  builtInAttempted = false,
}: UnsupportedFileViewerProps) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [blockedByMetadata, setBlockedByMetadata] = useState(false);
  const attempted = useRef(false);
  const allowSystemOpen = !blockedByMetadata && canOpenWithSystemDefaultApp(filePath);

  const verifyAllowed = useCallback(async (signal?: AbortSignal) => {
    // Metadata uses the same real-path/allowed-root checks as file preview.
    const response = await fetch(buildFileMetaUrl(filePath, { sessionId: sourceSessionId }), { signal, cache: "no-store", redirect: "error" });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result?.error ?? `HTTP ${response.status}`);
    }
  }, [filePath, sourceSessionId]);

  const openWithDefaultApp = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    const result = await openFileWithSystemDefaultApp({ filePath, desktop: window.piDesktop, signal });
    setBusy(false);
    if (signal?.aborted) return;
    if (result.kind === "opened-external") {
      setStatus(t("files.openedWithDefaultAppTitle"));
    } else if (result.reason === "executable") {
      setBlockedByMetadata(true);
    } else {
      setError(result.reason === "desktop-only" ? t("files.desktopOpenOnly")
        : result.reason === "missing" ? t("fileReference.missing")
          : result.errorMessage || t("files.openWithDefaultAppFailed"));
    }
  }, [filePath, t]);

  const reveal = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await verifyAllowed(signal);
      if (signal?.aborted) return;
      if (!window.piDesktop?.revealPath) throw new Error(t("chatContext.desktopOnly"));
      if (!await window.piDesktop.revealPath(filePath)) throw new Error(t("chatContext.revealFailed"));
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [filePath, t, verifyAllowed]);

  useEffect(() => {
    if (!active || builtInAttempted || attempted.current) return;
    const controller = new AbortController();
    // Schedule after effect replay so Strict Mode cannot suppress the only attempt.
    const timer = setTimeout(() => {
      attempted.current = true;
      void (allowSystemOpen ? openWithDefaultApp(controller.signal) : reveal(controller.signal));
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, allowSystemOpen, builtInAttempted, openWithDefaultApp, reveal]);

  return <div style={{ padding: 24, display: "grid", gap: 12, alignContent: "start" }}>
    <p>{!allowSystemOpen ? t("files.executableRevealOnly") : builtInAttempted ? t("files.builtInAttemptUnsupported") : t("files.unsupportedPreview")}</p>
    <p style={{ overflowWrap: "anywhere", color: "var(--text-muted)" }}>{filePath}</p>
    {status && <p role="status" style={{ color: "var(--text-muted)" }}>{status}</p>}
    {error && <p role="alert">{error}</p>}
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {allowSystemOpen && (
        <button type="button" disabled={busy} onClick={() => { void openWithDefaultApp(); }}>{t("files.openWithDefaultApp")}</button>
      )}
      <button type="button" disabled={busy} onClick={() => { void reveal(); }}>{t("chatContext.reveal")}</button>
      {allowSystemOpen && onTryBuiltIn && !builtInAttempted && (
        <button type="button" disabled={busy} onClick={onTryBuiltIn}>{t("files.tryBuiltInOpen")}</button>
      )}
      {allowSystemOpen && <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />}
    </div>
  </div>;
}
