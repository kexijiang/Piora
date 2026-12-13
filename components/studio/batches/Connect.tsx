"use client";

import type { Entry, StudioApp, Values } from "@/lib/studio/types";
import type { BatchInput } from "@/lib/studio/batches/contracts";
import { ExecutionInfo, FieldInput, uses } from "../Forms";
import { engine, fieldName } from "../labels";
import { useStudio } from "../state";
import { Button, Empty, Notice, s } from "../UI";
import { batchColumns } from "./Select";
import style from "./batch.module.css";

export interface Link {
  id:string;
  revision:number;
  columns:Values;
  fixed:Values;
}

export function connectTo(source:StudioApp,app:StudioApp):Link {
  const keys=new Set(batchColumns(source));
  return {id:app.id,revision:app.revision,
    columns:Object.fromEntries(app.spec.fields.map(f=>[f.name,keys.has(f.name) ? f.name : ""])),
    fixed:Object.fromEntries(app.spec.fields.map(f=>[f.name,f.initial ?? ""])),
  };
}
export function compose(rows:Entry[],link:Link):BatchInput[] {
  return rows.map(row=>({
    id:row.id,revision:row.revision,
    values:Object.fromEntries(Object.entries(link.columns).map(([key,name])=>[key,
      !name ? link.fixed[key] : name==="@note" ? row.note : row.values[name] ?? ""])),
  }));
}

export function Connect({source,target,link,rows,change,next,back}:{
  source:StudioApp;target?:StudioApp;link?:Link;rows:Entry[];change:(next?:Link)=>void;next:()=>void;back:()=>void;
}) {
  const {c,state}=useStudio();
  const columns=batchColumns(source);
  const apps=state.apps.filter(a=>!a.archived && a.spec.fields.length && (state.desktop || !uses(a.spec,"harmony")));
  const ready=target && link && rows.length>0;
  const sample=ready ? compose([rows[0]],link)[0].values : {};
  return <div className={s.stack} data-batch-connect="">
    <label className={s.field}><span>{c("处理应用","Process using")}</span>
      <select value={target?.id ?? ""} aria-label={c("处理应用","Process using")} onChange={e=>{
        const app=apps.find(a=>a.id===e.target.value);
        change(app ? connectTo(source,app) : undefined);
      }}>
        <option value="">{c("选择带输入栏的应用…","Choose an app with a form…")}</option>
        {apps.map(app=><option key={app.id} value={app.id}>
          {app.spec.title} · {engine(app.spec,c)}{app.id===source.id ? c(" · 当前应用"," · Same app") : ""}
        </option>)}
      </select>
    </label>
    {!apps.length && <Empty icon="list-check" title={c("先创建带输入栏的应用","Create an app with a form first")}/>}
    {link && !target && <Notice warning>{c("应用已改变，请重新选择。","This app changed. Please select it again.")}</Notice>}
    {ready && <>
      {source.id===target.id && uses(target.spec,"record") && <Notice warning>
        {c("当前应用会在原表中新增记录，已选的记录会保留。","This app can append records to the same table. Your selected rows are kept.")}
      </Notice>}
      <p className={s.hint}>{c("把记录列填入应用，或为整批填写固定值。同名列已自动选中，下一步可逐条修改。",
        "Use a column or a shared value for each input. Matching names are selected. You can edit individual rows next.")}</p>
      <div className={s.list}>
        {target.spec.fields.map(f=>{
          const from=link.columns[f.name];
          return <div className={style.mapping} key={f.name}>
            <div><strong>{f.name}{f.required ? " *" : ""}</strong>
              <div className={s.meta}>{fieldName(f.kind,c)}</div>
            </div>
            <select value={from} aria-label={c("输入来源 · ","Source · ")+f.name}
              onChange={e=>change({...link,columns:{...link.columns,[f.name]:e.target.value}})}>
              <option value="">{c("固定值或逐条填写","Shared value or edit later")}</option>
              <option value="@note">{c("记录备注","Entry note")}</option>
              {columns.map(col=><option key={col} value={col}>{c("列 · ","Column · ")+col}</option>)}
            </select>
            {from ? <div><div className={s.meta}>{c("第 1 条","Sample")}</div>
              <div className={s.cut}>{sample[f.name]?.slice(0,160) || c("空白","Blank")}</div></div> :
              <FieldInput field={f} value={link.fixed[f.name]} onChange={value=>change({...link,fixed:{...link.fixed,[f.name]:value}})}/>}
          </div>;
        })}
      </div>
      <details><summary>{c("查看应用步骤和权限","View steps and permissions")} · {target.spec.steps.length}</summary>
        <ExecutionInfo spec={target.spec} binding={target.binding}/>
      </details>
    </>}
    <div className={s.row}>
      <Button icon="arrowleft" onClick={back}>{c("重选记录","Select rows")} · {rows.length}</Button>
      <span className={s.grow}/>
      <Button variant="primary" icon="arrowright" disabled={!ready} onClick={next}>{c("逐条核对","Check inputs")}</Button>
    </div>
  </div>;
}
