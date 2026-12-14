"use client";

import { useState } from "react";
import type { RestoreReport } from "@/lib/studio/transfer/contracts";
import { post } from "../client";
import { stamp } from "../labels";
import { useStudio } from "../state";
import { Button, Choice, Heading, Notice, Problem, s } from "../UI";
import type { TransferRequest } from "./TransferPage";
import type { Decoded } from "./Restore";
import { Scope } from "./Common";

export function Review({decoded,request,cancel,done}:{
  decoded:Decoded;
  request:TransferRequest;
  cancel:()=>void;
  done:(report:RestoreReport)=>void;
}) {
  const {c,lang}=useStudio();
  const {preview,copy,requestKey}=decoded;
  const [chosen,choose]=useState<number[]>([]);
  const [notes,include]=useState(false);
  const selected=preview.apps.flatMap((_,i)=>chosen.includes(i)?[i]:[]);
  const apps=selected.map(i=>preview.apps[i]);
  const rows=apps.reduce((n,item)=>n+item.rows,0);
  const materials=[...new Set(apps.flatMap(app=>app.materials))].map(i=>preview.notes[i]);
  function select(values:number[]) {
    request.setError("");
    include(false);
    choose(values);
  }
  function restore() {
    void request.execute(signal=>post<RestoreReport>("copy.restore",{
      copy,token:preview.token,requestKey,selected,notes,
    },signal),done);
  }
  return <div className={s.stack} data-copy-preview="">
    <Heading actions={<Button small disabled={request.busy} onClick={cancel}>{c("关闭预览","Close preview")}</Button>}>
      {c("备份预览","Backup preview")} · {stamp(preview.saved,lang,true)}
    </Heading>
    <Scope />
    <div className={s.split}>
      <div className={s.stack}>
        <Heading actions={<Button variant="plain" small disabled={request.busy}
          onClick={()=>select(chosen.length===preview.apps.length?[]:preview.apps.map((_,i)=>i))}>
          {chosen.length===preview.apps.length?c("清空选择","Clear selection"):c("全选","Select all")}
        </Button>}>{c("选择要恢复的应用","Select apps to restore")}</Heading>
        <div className={s.list}>{preview.apps.map((item,i)=>
          <div className={s.item} key={i}>
            <Choice checked={chosen.includes(i)} disabled={request.busy}
              onChange={value=>select(value?[...chosen,i]:chosen.filter(n=>n!==i))}>
              <strong><bdi>{item.title}</bdi></strong>
              {" · "}{item.versions}{c(" 个版本"," versions")} · {item.rows.toLocaleString(lang)}{c(" 条记录"," entries")}
              <br/><span className={s.hint}>{[item.agenda&&c("日程","Calendar"),item.goal&&c("统计目标","Goal"),
                item.models&&c("使用模型","Uses models"),item.tools&&c("涉及项目或设备","Project or device"),
                item.hidden>0&&item.hidden+c(" 个历史列"," retired columns")].filter(Boolean).join(" · ")}</span>
              {!!item.fields.length && <><br/><span className={s.meta}>{c("当前列","Current columns")} · {item.fields.join("、")}</span></>}
              <br/><span className={s.meta}>{item.steps.join(" → ")}</span>
            </Choice>
          </div>)}</div>
      </div>
      <div className={s.shade+" "+s.stack}>
        <h2>{chosen.length}{c(" 个应用"," apps")} · {rows.toLocaleString(lang)}{c(" 条记录"," entries")}</h2>
        {materials.length>0 && <div className={s.short}>
          <Choice disabled={request.busy} checked={notes} onChange={value=>{request.setError("");include(value);}}>
            {c("把资料正文存入资料库并关联副本","Save source text in Library and link to copies")} · {materials.length}
          </Choice>
          <div className={s.hint}>{materials.map((item,i)=><p key={i}><bdi>{item.title}</bdi>
            {" · "}{item.characters.toLocaleString(lang)}{c(" 字符"," characters")}</p>)}
          </div>
          {notes && <p className={s.hint}>{c("笔记可被检索。运行副本时，相关正文可能交给模型。",
            "Notes will be searchable. Running a copy may send relevant text to a model.")}</p>}
        </div>}
        <Notice>{c("副本将保存在「已归档」。不会覆盖本机数据、连接原项目或触发任务。",
          "Copies start in Archived. Originals, project connections and triggers stay unchanged.")}</Notice>
        <Problem error={request.error} />
        <Button variant="primary" disabled={!chosen.length || request.busy} onClick={restore}>
          {request.busy?c("正在恢复…","Restoring…"):c("创建归档副本","Create archived copies")}
        </Button>
      </div>
    </div>
  </div>;
}
