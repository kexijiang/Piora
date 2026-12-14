"use client";

import { useRef, useState } from "react";
import type { EntryDetail, Pointer } from "@/lib/studio/find/contracts";
import type { Run } from "@/lib/studio/types";
import { matchesHere } from "@/lib/studio/find/match";
import { EntryForm } from "../Entries";
import { useStudio, useView, type Page } from "../state";
import { ContinueWith } from "../Handoff";
import { stamp } from "../labels";
import { Quote } from "../Quote";
import { Button, CopyButton, Heading, Loading, Notice, Problem, Title, s } from "../UI";
import { ChangedHit, FoundText } from "./FoundText";
import css from "./finder.module.css";

export function RunRecords({run}:{run:Run}) {
  const {c,go,state}=useStudio();
  const links=run.attempts.flatMap(a=>a.proofs.flatMap(proof=>
    proof.kind==="local" && proof.label==="entry" && proof.detail ? [{id:proof.detail,step:a.index+1}] : []));
  if (!links.length) return null;
  return <div className={s.row} data-run-records="">
    <span className={s.hint+" "+s.grow} style={{flexBasis:144}}>{c("本次写入","Saved by this task")} · {run.app.spec.title}</span>
    {links.map(({id,step})=><Button small icon="database" key={id}
      onClick={()=>go({view:"entry",appId:run.app.id,id,runId:run.id})}>
      {links.length===1 ? c("查看本次记录","Open saved entry") :
        c("第 ","Step ")+step+c(" 步的记录"," entry")}
    </Button>)}
    {state.apps.some(app=>app.id===run.app.id) && <Button small icon="list-check"
      onClick={()=>go({view:"app",id:run.app.id,tab:"entries"})}>
      {c("查看整张表","Open table")}
    </Button>}
  </div>;
}

export function Record({page}:{page:Extract<Page,{view:"entry"}>}) {
  const {c,lang,state,go,refresh:overview}=useStudio();
  const {data,error,refresh}=useView<EntryDetail>("entry",{id:page.id,app:page.appId,run:page.runId});
  const [editing,edit]=useState(false);
  const reader=useRef<HTMLDListElement>(null);
  const app=state.apps.find(a=>a.id===page.appId);
  const reload=()=>{refresh(); overview();};
  const table=app && <Button small icon="list-check" onClick={()=>go({view:"app",id:app.id,tab:"entries"})}>
    {c("查看整张表","Open table")}
  </Button>;
  if (error || !app) return <div className={s.stack}>
    <Problem error={error || "findScope"} retry={reload}/><div>{table}</div>
  </div>;
  if (!data) return <Loading/>;
  if (data.version!==app.revision) return <Problem error="findScope" retry={reload}/>;
  const {row}=data;
  if (editing && !app.archived) return <EntryForm app={app} key={row.id} row={row}
    close={()=>edit(false)} done={()=>{ edit(false); reload(); }} />;

  const fromTable=row.fromTable;
  const updated=stamp(row.updated,lang,true);
  const note=c("记录备注","Entry note");
  const label=c("记录详情","Entry details");
  const title=app.spec.title+" · "+label;
  const values:[string,string,boolean][]=Object.entries(row.values).map(([key,value])=>[key,value,false]);
  if (row.note) values.push([note,row.note,true]);
  const text=values.map(([name,value])=>name+c("：",": ")+value).join("\n");
  const found:Pointer|undefined=page.found;
  const pos=found?.position;
  const original=pos?.via==="value" ? row.values[pos.field] : pos?.via==="note" ? row.note : undefined;
  const changed=!!found && (found.revision!==row.revision || !original || !matchesHere(original,found));
  return <div className={s.stack} data-record-id={row.id}>
    <Title title={title} icon={app.spec.icon} subtitle={c("更新于 ","Updated ")+updated+" · v"+row.revision}
      actions={<>{table}
        {!app.archived && <Button small variant="primary" icon="edit" onClick={()=>edit(true)}>
          {c("编辑记录","Edit entry")}
        </Button>}
      </>} />
    {changed && <ChangedHit/>}
    {data.missingRun && <Notice>{c("原任务已移除，表格记录仍然保留。","The source task was removed. This entry is still available.")}</Notice>}
    <div className={s.box+" "+s.stack}>
      <Heading actions={<>
        {row.runId && <Button small icon="history" onClick={()=>go({view:"run",id:row.runId!})}>{c("查看原任务","Source task")}</Button>}
        {fromTable && <Button small icon="history" onClick={()=>go({view:"run",id:fromTable.runId,focus:fromTable})}>
          {c("查看原表 ","Source table ")+fromTable.table+" · "+c("第 ","Row ")+fromTable.row+c(" 行","")}
        </Button>}
      </>}>
        {c("保存于 ","Created ")+stamp(row.created,lang,true)}
      </Heading>
      {row.revision>1 && (row.runId || fromTable) && <Notice>
        {c("记录有过变动。原任务仍显示执行当时的输入和结果。","This record has changed. Its task keeps the original inputs and output.")}
      </Notice>}
      <dl ref={reader} className={css.record}>
        {values.map(([name,value,isNote])=>{
          const selected=!changed && found && (isNote ? pos?.via==="note" : pos?.via==="value" && name===pos.field);
          return <div key={(isNote?"note:":"field:")+name} className={css.item}>
            <dt><bdi>{name}</bdi></dt>
            <dd><FoundText text={value} found={selected ? found : undefined}/></dd>
          </div>;
        })}
      </dl>
      <div className={s.row}>
        <CopyButton text={text} label={c("复制记录","Copy entry")}/>
        <Quote title={title} text={text} reader={reader}/>
        <ContinueWith title={title} text={text} reader={reader}/>
      </div>
    </div>
  </div>;
}
