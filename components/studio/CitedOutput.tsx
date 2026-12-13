"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Attempt, Passage, TableOrigin } from "@/lib/studio/types";
import { layoutReport } from "@/lib/studio/report";
import { UseTables } from "./CollectTable";
import { ReportBody } from "./ReportBody";
import { useStudio } from "./state";
import { Quote } from "./Quote";
import { Action, Button, Heading, Notice, Switcher, s } from "./UI";
import lib from "./library.module.css";

type Props = { attempt: Attempt; passages: Map<number, Passage> };

export function CitedOutput({ attempt, passages, reader, className, tableSource, focus }: Props & {
  tableSource?:{title:string;runId:string;revision:number};focus?:TableOrigin;
  reader?: RefObject<HTMLDivElement | null>; className: string;
}) {
  const { c, go, state } = useStudio();
  const [active, select] = useState<{ number: number; button: HTMLButtonElement }>();
  const panel = useRef<HTMLDivElement>(null);
  const excerpt = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (active) panel.current?.focus({ preventScroll: true });
    if (active) panel.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const { citations, output } = attempt;
  const [format, display] = useState<"preview" | "source">("preview");
  const layout = useMemo(() => reader ? layoutReport(output,citations) : undefined,[reader,output,citations]);
  const hit = active && passages.get(active.number);
  const source = hit && state.sources.find(item => item.id === hit.sourceId);
  const stale = !!source && source.digest !== hit?.digest;
  const content: ReactNode[] = [];
  const cite = (number: number, key?: number) => {
    const target = passages.get(number);
    const label = "[" + number + "]";
    return !target ? label : <button type="button" key={key} className={lib.citation} title={target.title}
      aria-label={c("核对出处 ", "Review source ") + label + " " + target.title}
      aria-expanded={active?.number === number}
      onClick={event => select(active?.number === number ? undefined : { number, button: event.currentTarget })}>{label}</button>;
  };
  let position = 0;
  for (const { at, number } of citations?.spans ?? []) {
    const target = passages.get(number);
    const label = "[" + number + "]";
    if (!target || at < position || !output.startsWith(label, at)) continue;
    content.push(output.slice(position, at));
    content.push(cite(number,at));
    position = at + label.length;
  }
  content.push(output.slice(position));
  return <>
    {reader && <Heading actions={<>
      {tableSource && <UseTables report={layout} text={output} reader={reader} title={tableSource.title} receipt={{runId:tableSource.runId,revision:tableSource.revision}} />}
      {layout?.formatted && <Switcher label={c("阅读方式","Reading mode")} value={format}
      onChange={mode => { display(mode); select(undefined); }}
      items={[["preview",c("排版","Preview")],["source",c("原文","Source")]]} />}</>}>
      {c("本次结果", "Result")}
    </Heading>}
    {focus && format==="preview" && <span className={s.hint} data-source-location="">
      {c("来自表格 ","From table ")}{focus.table} · {c("数据行 ","Data row ")}{focus.row}
      {focus.edited && c(" · 记录已编辑，以下保留当时的原文。"," · The entry was edited. This is the original result.")}
    </span>}
    {reader ? <div className={className} ref={reader} data-report-text="">
      {layout?.formatted && format === "preview" ? <ReportBody report={layout} cite={cite} focus={focus} /> : <pre>{content}</pre>}
    </div> : <pre className={className}>{content}</pre>}
    {citations?.spans.length ? <span className={s.hint}>
      {c("点击编号核对任务当时引用的原文。", "Select a number to inspect the excerpt saved with this run.")}
    </span> : null}
    {citations?.unnumbered && <Notice warning>{c("回答没有标注出处，请在检索步骤核对原文。", "No references in this answer. Review the search step.")}</Notice>}
    {citations?.unmatched?.length ? <Notice warning>
      {c("以下编号在送入模型的原文中没有对应出处", "No matching excerpt was given to the model for") + " · " +
        citations.unmatched.map(number => "[" + number + "]").join(" ")}
    </Notice> : null}
    {citations?.overflow && <Notice warning>{c("编号较多，部分出处需在检索步骤中核对。", "Review additional references in the search steps.")}</Notice>}
    {active && hit && <div className={s.shade + " " + s.short} ref={panel} tabIndex={-1}
      data-studio-citation={active.number} role="region" aria-label={c("任务引用原文", "Saved excerpt")}>
      <div className={s.row}>
        <strong className={s.grow}>[{active.number}] {hit.title}</strong>
        <Action icon="close" label={c("收起出处", "Hide excerpt")} onClick={() => { active.button.focus(); select(undefined); }} />
      </div>
      <span className={s.meta}>{c("运行时的摘录", "At run time")} · {c("起始位置 ", "Offset ")}{hit.offset}</span>
      <pre className={lib.excerpt} ref={excerpt}>{hit.text}</pre>
      {!source ? <Notice warning>{c("资料库已无此项，保留任务中的原始摘录。", "This source is no longer in the library. The original excerpt is preserved here.")}</Notice> :
        stale && <Notice warning>{c("资料在运行后已更新，上方是当时的摘录。", "The library has a newer version. The excerpt above is from the run.")}</Notice>}
      <code>SHA-256 · {hit.digest}</code>
      <div className={s.row}>
        {source && <Button small icon="external-link" onClick={() => go({ view: "source", id: source.id, offset: hit.offset, digest: hit.digest, length: hit.text.length })}>
          {stale ? c("查看新版", "View current version") : c("定位原文", "Open excerpt")}
        </Button>}
        <Quote reader={excerpt} title={hit.title} text={hit.text} />
      </div>
    </div>}
  </>;
}
