"use client";

import { Fragment, useEffect, useRef, type ReactNode } from "react";
import type { TableOrigin } from "@/lib/studio/types";
import type { RenderedReport, RunText } from "@/lib/studio/report";
import { useStudio } from "./state";
import { s } from "./UI";
import styles from "./report.module.css";

export function ReportBody({ report, cite, focus }: {
  focus?:TableOrigin;
  report: RenderedReport;
  cite: (number: number) => ReactNode;
}) {
  const { c } = useStudio();
  const original=useRef<HTMLTableRowElement>(null);
  useEffect(()=>{
    if (!focus) return;
    original.current?.focus({preventScroll:true});
    original.current?.scrollIntoView({block:"center",inline:"nearest"});
  },[focus]);
  const target=focus && report.blocks.filter(b=>b.type==="table" && b.rows.length>1)[focus.table-1];
  const inline = (spans: RunText[]) => spans.map((item,i) => {
    let content: ReactNode = item.reference ? cite(item.reference) : item.text;
    if (item.mono) content = <code>{content}</code>;
    if (item.italic) content = <em>{content}</em>;
    if (item.strike) content = <del>{content}</del>;
    if (item.bold) content = <strong>{content}</strong>;
    return <Fragment key={i}>{content}</Fragment>;
  });
  return <div className={styles.report} data-report-layout="">
    {report.blocks.map((block,i) => {
      if (block.type === "table") return <div key={i} className={styles.table} tabIndex={0}
        role="region" aria-label={c("结果表格","Result table")}>
        <table>
          <thead><tr>{block.rows[0]?.map((cell,j) => <th key={j} scope="col">{inline(cell)}</th>)}</tr></thead>
          <tbody>{block.rows.slice(1).map((row,j) => <tr key={j}
            ref={block===target && j+1===focus?.row ? original : undefined}
            tabIndex={block===target && j+1===focus?.row ? -1 : undefined}
            aria-current={block===target && j+1===focus?.row || undefined}>{row.map((cell,k) =>
            <td key={k}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
      const content = inline(block.spans);
      if (block.type === "rule") return <hr key={i} />;
      const body = block.type === "heading" ?
        <div className={styles.heading} data-level={block.level} role="heading" aria-level={Math.min(6,(block.level ?? 1)+2)}>{content}</div> :
        block.type === "code" ? <pre className={styles.code}>{content}</pre> :
        block.type === "quote" ? <blockquote>{content}</blockquote> : <p>{content}</p>;
      return <div key={i} className={styles.row} style={{paddingInlineStart:Math.max(0,Math.min(5,(block.indent ?? 0)-1))*16}}>
        {block.marker && <span className={styles.marker}>{block.marker}</span>}
        {body}
      </div>;
    })}
    {!!report.detached.length && <div className={s.row}>
      <span className={s.hint}>{c("核对其他出处","Review other sources")}</span>
      {report.detached.map(number => <Fragment key={number}>{cite(number)}</Fragment>)}
    </div>}
  </div>;
}
