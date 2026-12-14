"use client";

import { useLayoutEffect,useRef,useState } from "react";
import { relevantRoles } from "@/lib/studio/roles";
import type { Binding,Blueprint,Values } from "@/lib/studio/types";
import { parseBinding } from "@/lib/studio/validation";
import { begin,clean,type Trial } from "@/lib/studio/rehearsal/simulate";
import { freshValues,useStudio } from "../state";
import { localError } from "../labels";
import { Action,Button,Problem,s } from "../UI";
import { InputFields } from "../Forms";
import { Walkthrough } from "./Walkthrough";
import t from "./trial.module.css";

type Plan={spec:Blueprint;binding:Binding;values:Values;event:string};
type Draft=Omit<Plan,"event">;

export function TrialButton({spec,binding,values}:Draft) {
  const {c}=useStudio();
  const [opened,set]=useState<Plan>();
  const [issue,report]=useState<{spec:Blueprint;binding:Binding;message:string}>();
  function open() {
    try {
      const checked=clean(spec);
      const selected=parseBinding(relevantRoles(checked,binding),checked);
      const input=freshValues(checked);
      for (const [i,field] of checked.fields.entries()) {
        const raw=spec.fields[i].name;
        if (Object.hasOwn(values,raw)) input[field.name]=values[raw];
      }
      report(undefined);
      set({spec:checked,binding:selected,values:input,event:""});
    } catch(error) {
      report({spec,binding,message:localError(error,c)});
    }
  }
  return <>
    <Button small icon="branch-network" data-preview-flow="" aria-haspopup="dialog" onClick={open}>
      {c("试跑预览","Dry run")}
    </Button>
    {issue && issue.spec===spec && issue.binding===binding && <Problem error={issue.message}/>}
    {opened && <PreviewDialog plan={opened} close={()=>set(undefined)}/>}
  </>;
}

function start(plan:Plan):{trial?:Trial;error?:string} {
  try {
    return {trial:begin(plan.spec,plan.binding,plan.values,plan.event)};
  } catch(error) {
    return {error:error instanceof Error ? error.message : String(error)};
  }
}

function PreviewDialog({plan,close}:{plan:Plan;close:()=>void}) {
  const {c}=useStudio();
  const modal=useRef<HTMLDialogElement>(null);
  const title=useRef<HTMLHeadingElement>(null);
  const [form,set]=useState(plan);
  const [result,show]=useState(()=>start(plan));
  const {trial,error}=result;
  const {spec}=form;
  const event=spec.steps.some(step=>step.when?.slot==="@event" ||
    /\{\{\s*@event\s*\}\}/u.test(step.text+" "+(step.contains ?? "")));
  useLayoutEffect(()=>{
    const node=modal.current!;
    node.showModal();
    title.current?.focus();
    return ()=>node.close();
  },[]);
  return <dialog data-trial="" className={t.dialog} ref={modal} aria-label={c("试跑预览","Dry run")}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}
    onKeyDown={e=>{
      e.stopPropagation();
      if (e.altKey && e.key==="ArrowLeft" && !e.nativeEvent.isComposing) {
        e.preventDefault();close();
      }
    }}>
    <div className={t.frame}>
      <div className={t.head}>
        <div className={s.grow}>
          <div className={t.name}>
            <span>{c("本机试跑","Local preview")}</span>
            <h2 ref={title} tabIndex={-1}>{spec.title}</h2>
          </div>
          <p className={s.hint}>{c("只推演这份表单。不会写入记录、读取资料或文件，也不会调用模型和工具。",
            "Preview with this form only. No records saved, sources or files read, or models or tools called.")}</p>
        </div>
        {trial && <Button small onClick={()=>show({})}>{c("修改试填","Edit inputs")}</Button>}
        <Action icon="close" label={c("关闭试跑预览","Close dry run")} onClick={close}/>
      </div>
      {trial ? <Walkthrough trial={trial} close={close}/> :
        <div className={t.scroll}>
          <form className={t.form+" "+s.stack} autoComplete="off" data-trial-form="" onSubmit={e=>{
            e.preventDefault();
            show(start(form));
          }}>
            <h3>{c("试填数据","Sample inputs")}</h3>
            <div className={s.hint}>{c("这里的改动只用于这次试跑。重新推演会清空上次填写的示例返回。",
              "These edits apply inside this preview only. Trying again clears previous sample responses.")}</div>
            <InputFields spec={spec} values={form.values} preview change={values=>{set({...form,values});show({});}}/>
            {event && <label className={s.field}>
              <span>{c("模拟触发内容","Sample trigger text")}</span>
              <textarea rows={3} maxLength={4000} value={form.event} onChange={e=>{set({...form,event:e.target.value});show({});}}
                placeholder={c("手动运行时请留空","Leave blank for a manual run")}/>
            </label>}
            <Problem error={error}/>
            <div className={s.row+" "+s.end}>
              <Button type="submit" icon="arrowright" variant="primary">{c("查看推演","Preview steps")}</Button>
            </div>
          </form>
        </div>}
    </div>
  </dialog>;
}
