"use client";

import { useRef, useState } from "react";
import type { Entry, Field, StudioApp, TableAction } from "@/lib/studio/types";
import { post } from "./client";
import { useRequest, useStudio } from "./state";
import { stamp } from "./labels";
import { Action, Button, Confirm, Problem, s } from "./UI";
import v from "./entries.module.css";

type BoardProps = {
  app:StudioApp;
  locked:boolean;
  rows:Entry[];
  field:Field;
  refresh:()=>void;
  edit:(row:Entry)=>void;
};
export function EntryBoard({app,rows,field,refresh,edit,locked}:BoardProps) {
  const {c,lang,go,toast} = useStudio();
  const [target,setTarget] = useState<string>();
  const drag = useRef<Entry | null>(null);
  const request = useRequest();
  const options = [...(field.choices ?? [])];
  if (!field.required || rows.some(row => !row.values[field.name])) options.push("");
  const columns = [...new Set([...options,...rows.map(row=>row.values[field.name] || "")])];
  const label = (name:string) => name || c("未分类","Unassigned");
  const writable = (name:string) => !app.archived && (!name ? !field.required : field.choices?.includes(name));
  function move(row:Entry,value:string) {
    if (locked || !writable(value) || request.busy || (row.values[field.name] ?? "") === value) return;
    void request.execute(signal => post("entry.move",{
      appId:app.id,appRevision:app.revision,id:row.id,revision:row.revision,field:field.name,value,
    },signal),()=>{ toast(c("已移至 ","Moved to ") + label(value)); refresh(); });
  }
  return <div className={s.short}>
    <Problem error={request.error} retry={()=>{request.setError("");refresh();}} />
    {!app.archived && <p className={s.meta}>{c("拖动卡片或用下拉框切换分类。只修改此条记录，原任务保留执行时的输入。","Drag a card or choose a new category. Original task inputs are preserved.")}</p>}
    <div className={v.board} role="region" aria-label={c("记录看板","Entry board")} tabIndex={0} aria-busy={request.busy}>
      {columns.map((name,index)=>{
        const cards = rows.filter(row => (row.values[field.name] ?? "") === name);
        return <section key={name} className={v.lane} data-lane={name} data-target={target===name} data-color={index%5}
          onDragOver={e=>{
            if (drag.current && writable(name)) { e.preventDefault();e.dataTransfer.dropEffect="move";setTarget(name); }
          }}
          onDragLeave={e=>{ if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setTarget(undefined); }}
          onDrop={e=>{
            if (!drag.current) return;
            e.preventDefault();
            const row=drag.current;
            drag.current=null;
            setTarget(undefined);
            move(row,name);
          }}>
          <header className={s.line}><i /><strong className={s.grow}>{label(name)}</strong><span className={s.meta}>{cards.length}</span></header>
          {cards.map(row=>{
            const contents = Object.entries(row.values).filter(([key,value]) => key !== field.name && !!value);
            const title = (contents[0]?.[1] || row.note || label(name)).slice(0,100);
            return <article className={v.card} key={row.id} draggable={!locked && !app.archived && !request.busy} data-entry-card={row.id}
              onDragStart={e=>{
                drag.current=row;
                e.dataTransfer.setData("application/x-piora-entry",row.id);
                e.dataTransfer.effectAllowed="move";
              }} onDragEnd={()=>{drag.current=null;setTarget(undefined);}}>
              <div className={s.line}>
                <strong className={s.grow}>{title}</strong>
                {!app.archived && <Action icon="edit" label={c("编辑记录","Edit entry")} disabled={locked || request.busy} onClick={()=>edit(row)} />}
              </div>
              {contents.slice(1,5).map(([key,value])=><div key={key} className={s.cut}><span className={s.meta}>{key} · </span>{value.slice(0,120)}</div>)}
              {row.note && row.note !== title && <p>{row.note.slice(0,160)}</p>}
              <div className={s.line}>
                <time className={s.meta+" "+s.grow}>{stamp(row.updated,lang)}</time>
                {row.runId && <Action icon="history" label={c("查看任务","Open task")} onClick={()=>go({view:"run",id:row.runId!})} />}
              </div>
              {!app.archived && <select aria-label={c("移动记录","Move entry")+" · "+title} value={name} disabled={locked || request.busy}
                onChange={e=>move(row,e.target.value)}>
                {!writable(name) && <option disabled value={name}>{label(name)}</option>}
                {options.filter(writable).map(item=><option key={item} value={item}>{label(item)}</option>)}
              </select>}
            </article>;
          })}
          {!cards.length && <span className={s.meta}>{c("本页没有记录","No entries on this page")}</span>}
        </section>;
      })}
    </div>
  </div>;
}

export function UndoEntry({ app, change, refresh }: {app:StudioApp;change:TableAction;refresh:()=>void}) {
  const {c,lang,toast} = useStudio();
  const request = useRequest();
  const name = {
    phone:c("手机勾选","Checked off on phone"),import:c("导入","Import"),move:c("移动","Move"),delete:c("删除","Delete"),edit:c("修改","Edit"),create:c("添加","Add"),
  }[change.type];
  function submit(discard=false) {
    void request.execute(signal=>post(discard ? "entry.forget":"entry.undo",{
      appId:app.id,appRevision:app.revision,key:change.key,
    },signal),()=>{
      refresh();
      toast(discard ? c("已清除撤销记录","Undo history cleared") : c("已撤销","Undone"));
    });
  }
  return <div className={s.short}>
    <div className={s.row}>
      <span className={s.meta}>{c("最近手动操作","Last manual change")} · {name} {change.count} · {stamp(change.at,lang)}</span>
      {change.type === "import" ? <Confirm small prompt={c("移除本次导入的 ","Remove all ")+change.count+c(" 条记录？"," imported entries?")}
        onConfirm={()=>submit()} disabled={request.busy}>{c("撤销导入","Undo import")}</Confirm> :
        <Button variant="plain" small onClick={()=>submit()} disabled={request.busy}>{c("撤销","Undo")}</Button>}
      <Confirm small variant="plain" prompt={c("清除后无法撤销这次操作。","Clearing prevents undoing this change.")}
        onConfirm={()=>submit(true)} disabled={request.busy}>{c("清除撤销记录","Clear undo history")}</Confirm>
    </div>
    <Problem error={request.error} retry={refresh} />
  </div>;
}
