"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import { previewFailure } from "@/lib/file-preview/open-linked-file";
import { columnName, parseDelimited, TABLE_COLUMNS, TABLE_ROWS, type TablePreview, type WorkbookPreview } from "@/lib/file-preview/table";
import { PreviewMessage, PreviewShell } from "./PreviewShell";
import type { FileViewerProps } from "./shared";
import styles from "./PreviewShell.module.css";

function TableGrid({ preview, title }: { preview: TablePreview; title: string }) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState("");
  const headers = Array.from({ length: preview.columns }, (_, col) => columnName(col));
  const formulas = new Set(preview.formulas);
  const missing = t("files.noFormulaCache");
  const value = (row: (string | null)[], col: number) => row[col] === null ? missing : row[col] ?? "";
  const copy = async () => {
    const text = preview.rows.map(row => headers.map((_, col) => {
      const field = value(row, col);
      return /["\t\n\r]/.test(field) ? '"' + field.replaceAll('"', '""') + '"' : field;
    }).join("\t")).join("\n");
    try { await copyText(text); setFeedback("i18n.copied"); }
    catch { setFeedback("chatContext.copyFailed"); }
  };
  return <>
    {!preview.columns ? <PreviewMessage message="files.emptySheet" /> :
      <div className={styles.grid} tabIndex={0} role="region" aria-label={title}>
        <table aria-label={title}>
          <thead><tr><th />{headers.map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
          <tbody>{preview.rows.map((row, index) => <tr key={index}>
            <th scope="row">{index + 1}</th>
            {headers.map((column, col) => {
              const coordinate = column + (index + 1);
              const formula = formulas.has(coordinate);
              return <td key={column} data-formula={formula || undefined} data-missing={row[col] === null || undefined}
                title={formula ? row[col] === null ? missing : t("files.formulaCached") : coordinate}>{value(row, col)}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>}
    <div className={styles.summary}>
      <span>{t("files.tableDimensions", { rows: preview.rows.length, columns: preview.columns })}</span>
      {preview.truncated && <span role="status">{t("files.tableTruncated", { rows: TABLE_ROWS, columns: TABLE_COLUMNS })}</span>}
      {!!formulas.size && <span>{t("files.formulaCached")}</span>}
      {feedback && <span role="status">{t(feedback)}</span>}
      {!!preview.columns && <button type="button" onClick={() => void copy()}>{t("files.copyTable")}</button>}
    </div>
  </>;
}

export function DelimitedViewer({ filePath, content, format }: { filePath: string; content: string; format: "csv" | "tsv" }) {
  const table = useMemo(() => parseDelimited(content, format), [content, format]);
  return <div className={styles.workbook}>
    {table ? <TableGrid preview={table} title={getFileName(filePath)} /> : <PreviewMessage message="files.invalidDelimited" />}
  </div>;
}

export function WorkbookViewer(props: FileViewerProps) {
  const [sheet, setSheet] = useState(0);
  if (props.active === false) return null;
  return <PreviewShell {...props}>
    {() => <WorkbookSheets {...props} sheet={sheet} setSheet={setSheet} />}
  </PreviewShell>;
}

function WorkbookSheets({ filePath, sourceSessionId, sheet, setSheet }: FileViewerProps & {
  sheet: number; setSheet: (index: number) => void;
}) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<WorkbookPreview>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    void fetch(getFileApiUrl(filePath, "preview", sourceSessionId, { sheet }), { cache: "no-store", redirect: "error", signal })
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (signal.aborted) return;
        if (sheet && result?.code === "INVALID_SHEET") setSheet(0);
        else if (!response.ok || !result) setError(previewFailure(response.status, result?.code));
        else setPreview(result);
      })
      .catch(() => { if (!signal.aborted) setError("fileReference.unavailable"); });
    return () => controller.abort();
  }, [filePath, sourceSessionId, sheet, setSheet]);

  return <div className={styles.workbook}>
    {preview && <div role="tablist" aria-label={t("files.sheets")} className={styles.tabs}>
      {preview.sheets.map((name, index) => <button type="button" key={index} title={name} role="tab"
        aria-selected={index === sheet} tabIndex={index === sheet ? 0 : -1}
        onClick={() => setSheet(index)}
        onKeyDown={event => {
          const count = preview.sheets.length;
          const next = event.key === "ArrowRight" ? (index + 1) % count : event.key === "ArrowLeft" ? (index + count - 1) % count
            : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : null;
          if (next === null) return;
          event.preventDefault();
          (event.currentTarget.parentElement?.children[next] as HTMLButtonElement)?.focus();
          setSheet(next);
        }}>{name}</button>)}
    </div>}
    {error ? <PreviewMessage message={error} /> : preview?.sheet === sheet
      ? <TableGrid key={sheet} preview={preview} title={preview.sheets[sheet]} />
      : <PreviewMessage message="i18n.loading" />}
  </div>;
}
