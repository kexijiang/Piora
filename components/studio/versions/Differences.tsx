"use client";

import { useState } from "react";
import { changes,highlight,type Attribute,type Cell,type Change,type Definition,type Difference } from "@/lib/studio/versions/compare";
import type { AppIcon,FieldKind,StepKind } from "@/lib/studio/types";
import { conditionLabel } from "../Condition";
import { sourceCaption } from "../folders/locations";
import { fieldName,stepLabel } from "../labels";
import { type Copy,useStudio } from "../state";
import { Button,Glyph,s } from "../UI";
import v from "./versions.module.css";

const labels:Record<Attribute,[string,string]>={
  title:["名称","Title"],description:["简介","Description"],icon:["图标","Icon"],position:["顺序","Position"],
  fieldKind:["参数类型","Input type"],required:["必填","Required"],total:["计入合计","Include in totals"],
  whole:["只允许整数","Integers only"],nonnegative:["不允许负数","No negative numbers"],
  hint:["填写提示","Hint"],initial:["默认值","Default"],choices:["选项","Options"],
  stepKind:["步骤类型","Step type"],text:["内容","Content"],checks:["必做检查","Required checks"],
  contains:["应包含","Must contain"],column:["计算结果列","Calculated column"],when:["执行条件","Condition"],
  role:["分工","Role"],identity:["助手","Assistant"],model:["指定模型","Pinned model"],
  recentFields:["引用列","Recent columns"],recentLimit:["最近记录上限","Recent entry limit"],
  recentNote:["附上记录备注","Include entry notes"],
  strategy:["选择策略","Model policy"],budget:["模型步骤上限","Model step limit"],
  project:["项目","Project"],sources:["资料范围","Sources"],sourceSession:["原会话","Original chat"],language:["语言","Language"],
};

function subject(item:Change,c:Copy) {
  switch (item.part) {
    case "field":return c("参数","Input")+" · "+item.name;
    case "role":return c("角色","Role")+" · "+item.name;
    case "step":return c("步骤 ","Step ")+((item.index ?? 0)+1);
    case "connection":return c("连接与用量","Connections");
    case "about":return c("应用信息","About the app");
  }
}

function Value({entry,attribute,definition,index}:{
  entry?:Cell;attribute:Attribute;definition:Definition;index?:number;
}) {
  const {c,state}=useStudio();
  if (entry===undefined) return <span className={s.meta}>{c("无","None")}</span>;
  if (entry==="") return <span className={s.meta}>{c("（空白）","(blank)")}</span>;
  if (typeof entry==="boolean") return c(entry?"是":"否",entry?"Yes":"No");
  if (Array.isArray(entry)) {
    if (!entry.length) return c("无","None");
    return <ol className={v.list}>
      {entry.map((value,n)=>{
        const src=attribute==="sources" && state.sources.find(item=>item.id===value);
        return <li key={n}><bdi>{src ? sourceCaption(src):value}</bdi>
          {src && <div className={s.meta}>{value}</div>}</li>;
      })}
    </ol>;
  }
  if (typeof entry==="object") return <>{conditionLabel(definition.spec,index!,entry,c)} <code>{entry.slot}</code></>;
  if (attribute==="fieldKind") return fieldName(entry as FieldKind,c);
  if (attribute==="stepKind") return stepLabel(entry as StepKind,c);
  if (attribute==="icon") return <span className={s.row}><Glyph icon={entry as AppIcon}/>{entry}</span>;
  if (attribute==="identity") {
    const identity=state.identities.find(item=>item.id===entry);
    if (identity) return <>{identity.name}<div className={s.meta}>{entry}</div></>;
  }
  if (attribute==="strategy") return entry==="economy" ? c("成本优先","Lower price"):
    entry==="context" ? c("长文本优先","Long context"):c("默认模型","Default model");
  return <bdi>{entry}</bdi>;
}

function Pair({row,index,before,after,left,right}:Shared & {row:Difference;index?:number}) {
  const {c}=useStudio();
  const attribute=row.attribute;
  const mark=typeof row.from==="string" && typeof row.to==="string" && row.from && row.to &&
    ["title","description","initial","hint","text","contains","column","project","model"].includes(attribute)
    ? highlight(row.from,row.to) : undefined;
  return <div className={v.pair}>
    <div className={v.label}>{c(...labels[attribute])}</div>
    {[left,right].map((name,n)=>{
      const part=mark?.[n];
      return <div className={v.cell} key={n} data-version-side={n===0?"before":"after"}>
        <div className={v.side}>{name}</div>
        {part ? <bdi>{part.before}{part.marked && <mark>{part.marked}</mark>}{part.after}</bdi> :
          <Value entry={n===0 ? row.from:row.to} attribute={attribute} definition={n===0 ? before:after} index={index}/>}
      </div>;
    })}
  </div>;
}

type Shared={before:Definition;after:Definition;left:string;right:string};

export function Differences({label,...shared}:Shared & {label:string}) {
  const {c}=useStudio();
  const [open,toggle]=useState(false);
  const delta=changes(shared.before,shared.after);
  return <div className={s.short} data-compare-versions="">
    <div className={s.row}>
      <Button icon="branch-network" small aria-expanded={open} onClick={()=>toggle(!open)}>
        {label} · {delta.length}
      </Button>
      {open && <span className={s.meta}>{shared.left} → {shared.right}</span>}
    </div>
    {open && <div className={v.content}>
      {delta.length ? <>
        <p className={s.hint}>{c("按参数名和步骤序号对照。参数改名会列为移除和新增，原值仍在旧记录中。",
          "Compare by field name and step number. A rename is one removal and one addition. Previous entries keep their values.")}</p>
        {delta.map((item,i)=><section key={i} data-version-change={item.part} className={v.section}>
          <div className={v.heading}>
            <h3 className={s.grow}><bdi>{subject(item,c)}</bdi></h3>
            <span data-operation={item.operation}>
              {item.operation==="add" ? c("新增","Added"):item.operation==="remove" ? c("移除","Removed"):c("更改","Changed")}
            </span>
          </div>
          {item.rows.map(row=><Pair key={row.attribute} row={row} index={item.index} {...shared}/>)}
        </section>)}
      </> : <p className={s.hint}>
        {c("应用信息、表单、步骤和连接完全相同。","App details, fields, steps and connections match.")}
      </p>}
    </div>}
  </div>;
}
