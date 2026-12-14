"use client";

import { useRef, useState } from "react";
import { readsRows } from "@/lib/studio/recent/policy";
import { parseInputs } from "@/lib/studio/validation";
import type { AppVersion, StudioApp, Values } from "@/lib/studio/types";
import type { BatchInput, BatchPreview, BatchPage, BatchRequest } from "@/lib/studio/batches/contracts";
import { localId, post } from "../client";
import { ExecutionInfo, InputFields, uses } from "../Forms";
import { localError } from "../labels";
import { useRequest, useStudio } from "../state";
import { Action, Button, Choice, Confirm, Heading, Notice, Problem, s } from "../UI";
import style from "./batch.module.css";

export function Scope({app,rules}:{app:AppVersion;rules:string[]}) {
  const { c }=useStudio();
  const existing=app.binding.recent && readsRows(app.spec);
  return <>
    {existing && <Notice warning>{c("有步骤会读取处理应用表中的近期记录。每一条执行时都可能看到前面新增的记录。",
      "A step reads recent entries from this app. Earlier rows can affect later results.")}</Notice>}
    {!!rules.length && <Notice warning>{c("下列自动化可能随记录变化或任务完成而启动，停止本批不会撤回已触发的任务。",
      "These automations may react to entry changes or completed work. Stopping the batch cannot recall triggered tasks.")}
      <div>{rules.join(" · ")}</div>
    </Notice>}
  </>;
}

/** Keep secondary identifiers visible when all records share a title. */
export function rowLabel(values:Values) {
  const parts=Object.values(values).map(v=>v.replace(/\s+/g," ").trim()).filter(Boolean);
  return parts.slice(0,2).map(v=>v.length>52 ? v.slice(0,51)+"…" : v).join(" · ");
}

export function Rows({values}:{values:Values}) {
  const {c}=useStudio();
  return <dl className={style.values}>
    {Object.entries(values).map(([key,v])=><div key={key}><dt>{key}</dt><dd><pre>{v || c("（空白）","(Blank)")}</pre></dd></div>)}
  </dl>;
}

type Seal={ preview:BatchPreview; key:string; request:BatchRequest };
export function Verify({source,target,initial,back}:{source:StudioApp;target:StudioApp;initial:BatchInput[];back:()=>void}) {
  const { c,go }=useStudio();
  const [items,set]=useState(initial);
  const [editing,edit]=useState(-1);
  const [locked,seal]=useState<Seal>();
  const [tools,allow]=useState(false);
  const op=useRequest();
  const top=useRef<HTMLDivElement>(null);
  const issues=items.map(row=>{
    try { parseInputs(target.spec.fields,row.values); }
    catch(error){ return localError(error,c); }
  });
  const bad=issues.filter(Boolean).length;
  const check=()=>{
    const request={source:source.id,sourceRevision:source.revision,target:target.id,targetRevision:target.revision,rows:items};
    void op.execute(signal=>post<BatchPreview>("batch.preview",request,signal),preview=>{
      seal({preview,request,key:localId()});
      allow(false);
      top.current?.scrollIntoView({block:"start"});
      top.current?.focus({preventScroll:true});
    },false);
  };
  const send=()=>{
    if (!locked) return;
    void op.execute(signal=>post<BatchPage>("batch.start",{
      ...locked.request,key:locked.key,token:locked.preview.token,allowTools:tools,
    },signal),page=>go({view:"batch",id:page.id},true));
  };
  const list=locked ? locked.preview.rows : items.map(i=>i.values);
  return <div ref={top} tabIndex={-1} className={s.stack} data-batch-verify="" data-ready={!!locked}>
    <div className={s.row}>
      <strong>{target.spec.title} · v{target.revision}</strong>
      <span className={s.meta}>{list.length}{c(" 条独立任务"," separate tasks")}</span>
      <span className={s.grow}/>
      {!locked && (initial===items ? <Button small icon="arrowleft" onClick={back}>{c("调整列","Remap")}</Button> :
        <Confirm small disabled={op.busy} prompt={c("重新选择列会丢弃逐条修改。仍要返回？","Lose individual edits and remap?")} onConfirm={back}>
          {c("调整列","Remap")}
        </Confirm>)}
    </div>
    {!!bad && <Notice warning>{bad}{c(" 条需要补充或更正。修改只用于本次运行。"," rows need edits. Changes apply to this batch only.")}</Notice>}
    {!locked && !bad && <p className={s.hint}>{c("可修改每条输入，也可以选一条有代表性的记录放到第一位。这里的修改不会写回原表。",
      "Edit each input or pick a representative row to run first. Original entries stay unchanged.")}</p>}
    <div className={style.rows}>
      {list.map((values,i)=>{
        const label=rowLabel(values) || c("空白","Blank");
        const key=items[i].id;
        return <div key={key} data-review-position={i+1} className={style.detail}>
          <div className={s.line}>
            <span className={style.number}>{i+1}</span>
            <span className={s.cut+" "+s.grow}>{label}</span>
            {!i && <strong className={style.sample}>{c("试跑","Sample")}</strong>}
            {!!i && !locked && <Action icon="arrowup" label={c("用第 ","Run row ")+(i+1)+c(" 条试跑"," first")}
              disabled={op.busy} onClick={()=>{edit(-1);set([items[i],...items.filter(r=>r.id!==key)]);}}/>}
            {!locked && <Button small variant={issues[i] ? "soft" : "plain"}
              aria-expanded={editing===i} disabled={op.busy} onClick={()=>edit(editing===i ? -1 : i)}>
              {editing===i ? c("收起","Done") : c("修改","Edit")}
            </Button>}
          </div>
          {issues[i] && <strong className={style.error}>{issues[i]}</strong>}
          {editing===i && !locked ? <>
            {issues[i] && <Rows values={values}/>}
            <InputFields spec={target.spec} values={values} change={next=>set(items.map((r,j)=>j===i ? {...r,values:next} : r))}/>
          </> : <Rows values={values}/>}
        </div>;
      })}
    </div>
    {!locked ? <>
      <Problem error={op.error}/>
      <div className={s.row}>
        <span className={s.hint}>{c("预览只在本机检查。","Preview checks locally.")}</span><span className={s.grow}/>
        <Button variant="primary" icon="check" disabled={!!bad || op.busy} onClick={()=>{edit(-1);check();}}>
          {c("检查运行范围","Review run scope")}
        </Button>
      </div>
    </> : <>
      <Heading>{c("本次运行范围","Run scope")}</Heading>
      <ExecutionInfo spec={target.spec} binding={target.binding} expanded/>
      {locked.preview.modelSteps>0 && <p className={s.hint}>
        {c("全批按所有分支计，共 ","Across all branches, this batch has ")}{locked.preview.modelSteps}{c(" 个模型步骤。含重试的初始总额度为 "," model steps. The initial retry-inclusive allowance is ")}
        {locked.preview.maximumSteps}{c(" 步。实际调用次数和费用取决于执行过程。"," steps. Calls and cost depend on actual execution.")}
      </p>}
      <Scope app={target} rules={locked.preview.automations}/>
      <Notice>{c("现在会为每条记录保存独立的任务和已核对的输入。先运行第一条，其余等待你确认。稍后可在「任务」查看批次。",
        "Save a task and its inputs for each row. Only the first runs now. Find the batch in Tasks to continue.")}</Notice>
      {uses(target.spec,"agent") && <Choice checked={tools} onChange={allow}>
        {c("允许试跑任务在上述项目中使用工具，沿用现有权限。","Allow tools for the sample using existing project permissions.")}
      </Choice>}
      <Problem error={op.error}/>
      <div className={s.row}>
        <Button disabled={op.busy} onClick={()=>{seal(undefined);op.setError("");}}>{c("返回修改","Edit inputs")}</Button>
        <span className={s.grow}/>
        <Button icon="play" variant="primary" disabled={op.busy || (locked.preview.agents && !tools)} onClick={send}>
          {c("只运行第一条","Run first row only")}
        </Button>
      </div>
    </>}
  </div>;
}
