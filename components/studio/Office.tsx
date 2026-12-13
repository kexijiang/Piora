"use client";

import { useState } from "react";
import type { StudioOfficeInput } from "@/desktop/src/studio-io";
import type { Attempt, Passage, Run } from "@/lib/studio/types";
import { citedPassages } from "@/lib/studio/citations";
import { downloadOffice } from "./client";
import { useDownload, useRequest, useStudio } from "./state";
import { Action, Button, Choice, Heading, Problem, s } from "./UI";

export function OfficeFile({ source, name, label, small = false }: {
  source:StudioOfficeInput; name:string; label:string; small?:boolean;
}) {
  const { c, toast }=useStudio();
  const op=useRequest();
  return <>
    <Button small={small} icon="download" disabled={op.busy} data-office={source.format} onClick={() => {
      void op.execute(signal=>downloadOffice(name+"."+source.format,source,signal),result=>{
        if (result!=="cancelled") toast(result==="saved" ? c("已保存文件","File saved") : c("已请求下载","Download requested"));
      },false);
    }}>{op.busy ? c("正在导出…","Exporting…") : label}</Button>
    <Problem error={op.error} />
  </>;
}

export function ReportFiles({ run,attempt,passages,close }: {
  run:Run; attempt:Attempt; passages:Map<number,Passage>; close:()=>void;
}) {
  const { c,lang }=useStudio();
  const download=useDownload();
  const [includeSources,include]=useState(false);
  const hits=citedPassages(attempt,passages);
  const label=c("引用原文","Source excerpts");
  const name=run.app.spec.title+(includeSources ? "-"+label : "");
  function saveMarkdown() {
    const bibliography=[...hits].map(([number,hit])=>[
      "### ["+number+"] "+hit.title.replace(/\s+/g," "),
      hit.text.split("\n").map(line=>"> "+line).join("\n"),
      "SHA-256 · "+hit.digest+" · "+c("起始位置 ","Offset ")+hit.offset,
    ].join("\n\n"));
    const output=includeSources ? [attempt.output,"## "+label,...bibliography].join("\n\n") : attempt.output;
    void download(name+".md",output,"text/markdown");
  }
  return <div className={s.shade+" "+s.short} data-studio-result-files="">
    <Heading actions={<Action label={c("关闭导出","Close export")} icon="close" onClick={close}/>}>
      {c("导出本次结果","Export this result")}
    </Heading>
    {hits.size>0 && <Choice checked={includeSources} onChange={include}>
      {c("附上引用原文","Include source excerpts")} · {hits.size}
    </Choice>}
    <p className={s.hint}>{includeSources ? c("包含任务执行时的摘录，资料库中已移除的摘录也可能在内。分享前请核对。",
      "Includes excerpts as recorded at run time, even if removed from the library. Review before sharing.") :
      c("仅导出结果。Word 会保留标题和表格，Markdown 保留原始文本。","Export only the result. Word keeps headings and tables. Markdown keeps the original text.")}</p>
    <div className={s.row}>
      <OfficeFile name={name} label={c("Word 文档","Word document")} source={{format:"docx",id:run.id,revision:run.revision,includeSources,language:lang}}/>
      <Button icon="download" onClick={saveMarkdown}>{c("Markdown 文本","Markdown text")}</Button>
    </div>
  </div>;
}
