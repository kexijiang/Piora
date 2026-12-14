"use client";

import { useLayoutEffect,useRef,useState } from "react";
import { exampleLimit,simulate,type Line,type Trial } from "@/lib/studio/rehearsal/simulate";
import type { StepKind } from "@/lib/studio/types";
import { AliIcon } from "../../AliIcon";
import { type Copy,useStudio } from "../state";
import { Button,s } from "../UI";
import { LineDetails } from "./LineDetails";
import t from "./trial.module.css";

function hint(kind:StepKind,c:Copy) {
  switch (kind) {
    case "confirm": return c("试写你的答复，不会发送。","Try a reply. It stays in the preview.");
    case "search": return c("输入一段示例原文来查看后续效果。","Enter a sample passage for later steps.");
    case "agent": return c("本次未调用工具。示例只供后续步骤引用，正式运行仍须核对授权和检查结果。",
      "No tools ran. Samples feed later steps only. Live runs still require configured permissions and checks.");
    case "check": case "harmony": return c("本次未读取文件或设备记录。示例不能证明检查已通过。",
      "No file or device record was read. A sample cannot verify a check.");
    default:return c("填入一段可能的模型回复，看看接下来会发生什么。","Try a sample model reply to see what happens next.");
  }
}

function Answer({kind,value,change,apply,replace}:{
  kind:StepKind;value:string;change:(value:string)=>void;apply:()=>void;replace:boolean;
}) {
  const {c}=useStudio();
  const label=kind==="confirm"?c("示例答复","Sample reply"):c("示例返回","Sample response");
  return <form className={t.example+" "+s.short} onSubmit={e=>{e.preventDefault();apply();}}>
    <label className={s.field}>
      <span>{label}</span>
      <textarea aria-label={label} rows={3} value={value} autoComplete="off" maxLength={exampleLimit(kind)}
        onChange={e=>change(e.target.value)}/>
    </label>
    <div className={s.hint}>{hint(kind,c)}</div>
    {replace && <div className={s.hint}>{c("更新后会清空这一步之后的示例。","Updating clears later examples.")}</div>}
    <div className={s.row+" "+s.end}>
      <Button type="submit" variant="primary" disabled={!value.trim()} icon="arrowright">
        {replace ? c("更新并重新推演","Update and retry"):c("用示例继续","Continue with sample")}
      </Button>
    </div>
  </form>;
}

function lineLabel(item:Line|undefined,c:Copy) {
  if (!item) return c("未推演","Upcoming");
  return {
    ask:c("等你填写示例","Needs sample"),
    skipped:c("跳过","Skipped"),
    budget:c("已到上限","At limit"),
    calculated:c("本机推演","Local preview"),
    example:c("使用示例","Sample"),
    error:c("需要修改","Check input"),
  }[item.status];
}

export function Walkthrough({trial,close}:{trial:Trial;close:()=>void}) {
  const {c}=useStudio();
  const [trace,set]=useState(()=>simulate(trial));
  const [samples,save]=useState(()=>new Map<number,string>());
  const [edits,edit]=useState(()=>new Map<number,string>());
  const [selected,select]=useState(trace.lines.length-1);
  const [writing,reopen]=useState<number>();
  const content=useRef<HTMLDivElement>(null);
  const active=useRef<HTMLButtonElement>(null);
  const {spec,binding}=trial;
  const line=trace.lines[selected];
  const step=spec.steps[selected];
  const last=trace.lines.length-1;
  const value=edits.get(selected) ?? samples.get(selected) ?? "";
  const finished=trace.end;
  const ask=line.status==="ask" || writing===selected;

  useLayoutEffect(()=>{
    const pane=content.current!;
    pane.scrollTop=0;
    active.current?.scrollIntoView({block:"nearest",inline:"nearest"});
    pane.focus({preventScroll:true});
  },[selected,trace]);
  function submit() {
    if (!value.trim()) return;
    const kept=new Map([...samples].filter(([n])=>n<selected));
    kept.set(selected,value);
    const next=simulate(trial,kept);
    save(kept);
    edit(new Map());
    reopen(undefined);
    set(next);
    select(next.lines.length-1);
  }
  return <>
    <div className={t.body}>
      <nav className={t.rail} aria-label={c("推演步骤","Preview steps")}>
        {spec.steps.map((item,i)=>{
          const part=trace.lines[i];
          return <button key={i} ref={i===selected ? active:null} type="button"
            aria-current={i===selected ? "step" : undefined} data-trial-line={i+1}
            data-preview-state={part?.status} disabled={!part} onClick={()=>select(i)}>
            <span className={t.ordinal}>{i+1}</span>
            <span><strong>{item.title}</strong><span className={s.meta}>{lineLabel(part,c)}</span></span>
          </button>;
        })}
      </nav>
      <div className={t.pane} data-trial-detail={selected+1}>
        <div className={t.detail+" "+s.stack} tabIndex={0} ref={content}
          role="region" aria-label={step.title}>
          <LineDetails line={line} trial={trial}/>
          {line.status==="example" && !ask && <div className={s.row}>
            <Button small icon="edit" onClick={()=>reopen(selected)}>{c("修改示例","Edit sample")}</Button>
          </div>}
          {ask && <Answer key={selected} kind={step.kind} value={value} change={v=>edit(new Map(edits).set(selected,v))}
            replace={samples.has(selected)} apply={submit}/>}
        </div>
        <div className={t.pager}>
          <Button small onClick={()=>select(selected-1)} disabled={!selected} icon="arrowleft">
            {c("上一步","Previous")}
          </Button>
          {selected<last ? <Button small onClick={()=>select(selected+1)}>{c("下一步","Next")} <AliIcon name="arrowright" size={14}/></Button> :
            <Button small onClick={close}>{c("返回应用","Back to app")}</Button>}
        </div>
      </div>
    </div>
    <div className={t.status} role="status" data-trial-end={finished}>
      <strong>{finished ? c("推演结束","End of preview"):lineLabel(trace.lines[last],c)}</strong>
      <span>{c("模拟记录 ","Sample rows ")}{trace.records}</span>
      <span>{c("模型步骤 ","Model steps ")}{trace.models}/{binding.budget}</span>
      {!!samples.size && <span>{c("使用了 ","Using ")}{samples.size}{c(" 个示例，不代表真实结果"," samples. No real results")}</span>}
    </div>
  </>;
}
