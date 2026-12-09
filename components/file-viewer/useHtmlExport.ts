"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyPngBlob } from "@/lib/clipboard";
import { buildHtmlExportFileName } from "@/lib/file-preview/html-preview";
import { parseSvgWarningsHeader, type HtmlExportFormat, type HtmlSvgExportWarning } from "@/lib/file-preview/html-svg-export";

type CopyPngState = "idle" | "pending" | "success" | "error";
type ExportAction = "copy-png" | "export-png" | "export-svg";
type ExportNotice = { title: string; message: string; tone: "info" | "error" };
class ExportResponseError extends Error {
  constructor(readonly status: number) {
    super("HTML export failed");
  }
}

async function requestHtmlExport(html: string, format: HtmlExportFormat, width: number, signal: AbortSignal): Promise<Response> {
  const response = await fetch("/api/html-preview/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ html, format, width }),
    signal,
  });
  if (!response.ok) throw new ExportResponseError(response.status);
  return response;
}

export function useHtmlExport({
  html, title, width, triggerRef,
}: {
  html: string;
  title: string;
  width: number;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  const [busyAction, setBusyAction] = useState<ExportAction | null>(null);
  const [copyPngState, setCopyPngState] = useState<CopyPngState>("idle");
  const [notice, setNotice] = useState<ExportNotice | null>(null);
  const actionRef = useRef<AbortController | null>(null);

  useEffect(() => () => actionRef.current?.abort(), []);

  useEffect(() => {
    if (copyPngState !== "success" && copyPngState !== "error") return;
    const timer = window.setTimeout(() => setCopyPngState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyPngState]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function download(blob: Blob, extension: "html" | HtmlExportFormat) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    try {
      link.href = url;
      link.download = buildHtmlExportFileName(title, extension);
      (triggerRef.current?.closest("dialog[open]") ?? document.body).appendChild(link);
      link.click();
    } finally {
      link.remove();
      // Leave the URL alive briefly so it can be opened even if the viewer closes.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function notifySvgWarnings(warnings: HtmlSvgExportWarning[]) {
    if (warnings.length === 0) return;
    const hints = {
      "foreign-object": t("htmlPreview.svgForeignObjectHint"),
      "js-animation-omitted": t("htmlPreview.svgJsAnimationHint"),
      "canvas-rasterized": t("htmlPreview.svgCanvasRasterizedHint"),
      "canvas-omitted": t("htmlPreview.svgCanvasOmittedHint"),
      "svg-assets-omitted": t("htmlPreview.svgAssetsOmittedHint"),
    };
    setNotice({ title: t("htmlPreview.svgExportNoticeTitle"), message: warnings.map((warning) => hints[warning]).join(" "), tone: "info" });
  }

  async function run(action: ExportAction) {
    if (actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    const { signal } = controller;
    setNotice(null);
    setBusyAction(action);
    if (action === "copy-png") setCopyPngState("pending");
    try {
      const format = action === "export-svg" ? "svg" : "png";
      const response = requestHtmlExport(html, format, width, signal);
      if (action === "copy-png") {
        await copyPngBlob(response.then((value) => value.blob()), signal);
        if (!signal.aborted) setCopyPngState("success");
        return;
      }
      const result = await response;
      const blob = await result.blob();
      if (signal.aborted) return;
      download(blob, format);
      if (format === "svg") notifySvgWarnings(parseSvgWarningsHeader(result.headers.get("X-Piora-Svg-Warnings")));
    } catch (error) {
      if (signal.aborted) return;
      if (action === "copy-png") setCopyPngState("error");
      const status = error instanceof ExportResponseError ? error.status : null;
      const message = status === 413 ? t("htmlPreview.exportTooLarge")
        : status === 429 ? t("htmlPreview.exportBusy")
          : status === 504 ? t("htmlPreview.exportTimedOut")
            : status === null && action === "copy-png" ? t("htmlPreview.copyPngFailed") : t("htmlPreview.exportRenderFailed");
      setNotice({ title: t("htmlPreview.exportFailedTitle"), message, tone: "error" });
    } finally {
      if (!signal.aborted) setBusyAction(null);
      actionRef.current = null;
      // A clipboard rejection can happen before the PNG response arrives.
      controller.abort();
    }
  }

  function downloadHtml() {
    download(new Blob([html], { type: "text/html;charset=utf-8" }), "html");
  }

  return { busyAction, copyPngState, notice, dismissNotice: () => setNotice(null), run, downloadHtml };
}
