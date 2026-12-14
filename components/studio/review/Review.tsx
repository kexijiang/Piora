"use client";

import { useState } from "react";
import { resources,type Comparison,type Resource,type Snapshot } from "@/lib/studio/review/resources";
import type { Run } from "@/lib/studio/types";
import { useRequest,useStudio,type Copy } from "../state";
import { post } from "../client";
import { stamp } from "../labels";
import { Button,CopyButton,Problem,s } from "../UI";
import t from "./review.module.css";

const labels:Record<Comparison["state"],[string,string]>={
  same:["内容相同","Same content"],
  changed:["内容已变","Changed"],
  missing:["已找不到","Not found"],
  unavailable:["无法读取","Unavailable"],
  detached:["已解除关联","Access detached"],
};
function displayText(name:string) {
  return name.replace(/[\p{Cc}\p{Bidi_Control}]/gu,"�");
}
function previous(c:Copy) {
  return c("当时未通过原检查","The original check failed");
}
function heading(item:Resource,c:Copy) {
  return (item.kind==="source"? c("资料库","Library"):c("项目文件","Project file"))+
    " · "+c("步骤 ","Step ")+item.steps.join(", ");
}
function report(run:Run,targets:Resource[],result:Snapshot,c:Copy,lang:string) {
  return [displayText(run.app.spec.title)+" · v"+run.app.revision+" · "+run.id,
    c("任务开始于 ","Run started ")+stamp(run.started,lang,true),
    c("内容核对于 ","Compared ")+new Date(result.at).toLocaleString(lang),
    c("仅对比项目文件和资料库已保存的内容。原检查结论保留。","Comparison covers project files and saved library text only. The original verdict stands."),
    ...targets.map((item,i)=>{
      const row=result.items[i];
      return ["",heading(item,c)+" · "+displayText(item.title),
        c(...labels[row.state])+(item.mismatch ? " · "+previous(c):""),
        ("renamed" in row && row.renamed)?c("现名 ","Renamed to ")+displayText(row.renamed):"",
        c("原 SHA-256 ","Original SHA-256 ")+item.digest,
        "digest" in row?c("现 SHA-256 ","Current SHA-256 ")+row.digest:""].filter(Boolean).join("\n");
    })].join("\n\n");
}

function Item({item,row}:{item:Resource;row?:Comparison}) {
  const {c}=useStudio();
  return <li className={t.item} data-comparison={row?.state} data-mismatch={item.mismatch || undefined}>
    <div className={s.row}>
      <div className={s.grow}>
        <div className={s.meta}>{heading(item,c)}</div>
        <strong><bdi>{displayText(item.title)}</bdi></strong>
        {row && "renamed" in row && row.renamed && <div className={s.hint}>
          {c("现名 ","Renamed to ")}<bdi>{displayText(row.renamed)}</bdi></div>}
      </div>
      {row && <div className={t.result}>{c(...labels[row.state])}</div>}
    </div>
    {item.mismatch && <div className={t.warning}>{previous(c)}</div>}
    {row && <details className={t.hash}>
      <summary>SHA-256{"bytes" in row && row.bytes!==undefined ? " · "+row.bytes.toLocaleString()+" B":""}</summary>
      <div>{c("运行时","During run")} <code>{item.digest}</code></div>
      {"digest" in row && <div>{c("核对时","At comparison")} <code>{row.digest}</code></div>}
    </details>}
  </li>;
}

export function Review({run}:{run:Run}) {
  const {c,lang}=useStudio();
  const [open,expand]=useState(false);
  const [result,set]=useState<Snapshot>();
  const op=useRequest();
  const targets=resources(run);
  if (!targets.length) return null;
  const files=targets.some(item=>item.kind==="file");
  const docs=targets.some(item=>item.kind==="source");
  const review=()=>{
    set(undefined);
    void op.execute(signal=>post<Snapshot>("run.compare",{id:run.id,revision:run.revision},signal),set,false);
  };
  const same=result?.items.filter(row=>row.state==="same").length ?? 0;
  return <section className={open ? s.box+" "+s.short : s.row} data-run-compare="">
    <div className={s.row}>
      <Button icon="history" small aria-expanded={open} onClick={()=>expand(!open)}>
        {c("核对当前版本","Compare current versions")} · {targets.length}
      </Button>
      {result && <span className={s.meta}>
        {c("内容相同 ","Same content ")}{same}/{targets.length} · {new Date(result.at).toLocaleString(lang)}
      </span>}
    </div>
    {open && <>
      <div className={s.hint}>
        {files && <div>{c("开始后只读下列文件，核对与任务当时的内容是否相同。","Compare the listed files with their contents at run time, read only.")}</div>}
        {docs && <div>{c("资料仅核对已存的正文，未同步的原文件变动不在此列。","Library items use saved text only. Unsynced changes to the originals are excluded.")}</div>}
        <div>{c("不会重新执行任务或更改当时的检查结果。","The task and its original verdict stay unchanged.")}</div>
      </div>
      <div className={s.row}>
        <Button small variant="primary" onClick={review} disabled={op.busy}>
          {op.busy ? c("正在核对…","Comparing…"):result ? c("再次核对","Compare again"):c("开始核对","Compare")}
        </Button>
        {op.busy && <Button small onClick={op.cancel}>{c("取消","Cancel")}</Button>}
        {result && <CopyButton text={report(run,targets,result,c,lang)} label={c("复制对比结果","Copy comparison")}/>}
        <span role="status" className={s.hint}>{result &&
          (targets.length===same ? c("全部内容相同","No content differences"):
            c("有变化或无法核对的项目 ","Changed or unavailable ")+(targets.length-same))}</span>
      </div>
      <Problem error={op.error}/>
      <ul className={t.items}>
        {targets.map((item,i)=><Item key={i} item={item} row={result?.items[i]} />)}
      </ul>
    </>}
  </section>;
}
