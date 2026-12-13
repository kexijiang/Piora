"use client";
import { useState } from "react";
import { available, type LinkedDocument, type ReviewedFile, type ReviewItem } from "@/lib/studio/folders/contracts";
import { type Copy, useStudio } from "../state";
import { Button, Choice, Heading, Notice, s } from "../UI";
import f from "./folder.module.css";

function label(status:ReviewItem["status"], c:Copy) {
  switch(status){
    case "new": return c("新增","New");
    case "updated": return c("更新","Update");
    case "same": return c("未变","Current");
    case "changed": return c("已移除或变动，请重新查看目录","Missing or changed. List again.");
    case "ambiguous": return c("存在多个关联，请单独刷新","Multiple links. Update separately.");
    case "tooLarge": return c("正文超出 50 万字","Over 500,000 characters");
    case "unreadable": return c("未提取到正文，请检查文档内容或编码","No text extracted. Check the file or encoding.");
  }
}

export function ReviewFiles({ review, disabled, confirm }: {
  review: ReviewItem[];
  disabled: boolean;
  confirm:(files:ReviewedFile[],acknowledge:boolean)=>void;
}) {
  const { c,lang } = useStudio();
  const valid = review.filter(available);
  const [paths,setPaths] = useState(()=>valid.map(row=>row.path));
  const [current,focus] = useState(()=>valid.find(row=>row.status==="updated") ?? valid[0]);
  const [acknowledged,setAck] = useState(false);
  const chosen = valid.filter(r=>paths.includes(r.path));
  const affected = chosen.filter(r=>r.rules.length || r.pending);
  return <div className={s.stack}>
    <div className={s.row}>
      <h2 className={s.grow}>{c("核对正文","Check contents")} · {chosen.length} / {review.length}</h2>
      {!!valid.length && <Button variant="plain" small disabled={disabled} onClick={()=>{
        setPaths(paths.length===valid.length ? [] : valid.map(d=>d.path)); setAck(false);
      }}>{paths.length===valid.length ? c("全不选","Deselect all") : c("全选可用资料","Select all available")}</Button>}
    </div>
    <div className={current ? f.review : s.stack}>
      <div className={f.files}>
        {review.map(row=>available(row) ? <div key={row.path} className={f.pick} data-active={current===row}>
          <input type="checkbox" checked={paths.includes(row.path)} disabled={disabled}
            aria-label={c("保留 ","Include ")+row.path} onChange={e=>{
              setPaths(e.target.checked ? [...paths,row.path] : paths.filter(path=>path!==row.path));
              setAck(false);
            }}/>
          <button type="button" aria-pressed={current===row} aria-label={c("预览 ","Preview ")+row.path} onClick={()=>focus(row)}>
            <strong className={s.cut} title={row.path}>{row.path}</strong>
            <span className={s.meta}>{label(row.status,c)} · {row.length.toLocaleString(lang)}{c(" 字"," chars")}
              {(!!row.pending || !!row.rules.length) && <b className={f.caution}> · {c("需确认","Review impact")}</b>}</span>
          </button>
        </div> : <div className={f.blocked} key={row.path}><strong className={s.cut} title={row.path}>{row.path}</strong>
          <span className={s.meta}>{label(row.status,c)}</span></div>)}
      </div>
      {current && <section className={s.shade+" "+s.short} aria-label={c("正文预览","Text preview")}>
        <div><h3>{current.title}</h3><span className={s.meta}>{current.path}</span></div>
        <div className={s.hint}>
          {current.prior && <>v{current.prior.revision} · {current.prior.size.toLocaleString(lang)}{c(" 字"," chars")} → </>}
          {current.length.toLocaleString(lang)}{c(" 字"," chars")} · {label(current.status,c)}
        </div>
        <pre className={f.sample}>{current.excerpt}{current.excerpt.length<current.length ? "…" : ""}</pre>
        {!!current.apps.length && <p className={s.hint}>{c("引用它的应用","Used by")} · {current.apps.join(" / ")}</p>}
      </section>}
    </div>
    {!!affected.length && <Notice warning>
      <div className={s.short}>
        <b>{c("现有任务可能读到新内容，资料变更也可能触发自动化。","Open tasks may use the new content. Updates may trigger automations.")}</b>
        {affected.map(r=><p key={r.path}>{r.path}
          {!!r.rules.length && <> · {r.rules.join(" / ")}</>}
          {!!r.pending && <> · {r.pending}{c(" 个未结束任务"," unfinished tasks")}</>}</p>)}
        <Choice checked={acknowledged} onChange={setAck} disabled={disabled}>
          {c("我已核对这些引用，同意更新关联资料","I reviewed these references and agree to update the sources")}
        </Choice>
      </div>
    </Notice>}
    <div className={s.row}>
      <span className={s.hint+" "+s.grow}>{c("仅保存勾选项，原始文件不变。","Only selected items will be saved. Original files stay untouched.")}</span>
      <Button variant="primary" icon="link" disabled={disabled || !chosen.length || (!!affected.length && !acknowledged)}
        onClick={()=>confirm(chosen,!!affected.length && acknowledged)}>
        {c("确认关联","Confirm links")} · {chosen.length}
      </Button>
    </div>
  </div>;
}

export function Receipt({ files,again }: { files:LinkedDocument[]; again:()=>void }) {
  const { c,go } = useStudio();
  const count=(k:LinkedDocument["status"])=>files.filter(x=>x.status===k).length;
  return <section className={s.stack}>
    <Heading actions={<div className={s.row}>
      <Button small onClick={again}>{c("继续选择","Link more")}</Button>
      <Button variant="primary" icon="search" onClick={()=>go({view:"library",sourceIds:files.map(r=>r.id)})}>
        {c("检索这些资料","Search these sources")}
      </Button>
    </div>}>{c("已关联","Linked")} · {files.length}</Heading>
    <p className={s.hint} role="status">{c("新增 ","Added ")}{count("new")} · {c("更新 ","Updated ")}{count("updated")} · {c("未变 ","Unchanged ")}{count("same")}</p>
    <div className={s.list}>
      {files.map(r=><button type="button" key={r.id} className={s.click+" "+s.line} onClick={()=>go({view:"source",id:r.id})}>
        <span className={s.grow}><strong>{r.title}</strong><span className={s.meta+" "+s.cut} title={r.path}>{r.path}</span></span>
        <span className={s.meta}>{label(r.status,c)} · v{r.revision}</span>
      </button>)}
    </div>
  </section>;
}
