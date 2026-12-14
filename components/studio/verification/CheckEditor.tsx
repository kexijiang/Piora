"use client";

import { useId } from "react";
import { checkedCommand,checkLimit,presets } from "@/lib/studio/verification/checks";
import type { Step } from "@/lib/studio/types";
import { useStudio } from "../state";
import { localError } from "../labels";
import { Action,Button,Choice,s } from "../UI";
import v from "./checks.module.css";

export function CheckEditor({step,change}:{step:Step;change:(commands?:string[])=>void}) {
  const {c}=useStudio();
  const prefix=useId();
  const items=step.checks ?? [], names=items.map(checkedCommand);
  const blank=items.findIndex(item=>!item.trim());
  const full=items.length>=checkLimit;
  const replace=(i:number,value:string)=>change(items.map((cmd,n)=>i===n ? value : cmd));
  function move(index:number) {
    const next=items.slice();
    next.splice(index-1,0,next.splice(index,1)[0]);
    change(next);
  }
  return <div className={s.short}>
    <Choice checked={!!items.length} disabled={!!step.when} onChange={on=>change(on ? [""] : undefined)}>
      {c("要求命令检查通过","Require command checks")}
    </Choice>
    {step.when && <span className={s.meta}>{c("先关闭条件执行，才能要求每次都检查。","Remove the condition to require checks on every run.")}</span>}
    {!!items.length && <div className={s.shade+" "+s.short} data-check-editor="">
      <p className={s.hint}>{c(
        "智能体完成工作后，须按顺序逐条执行，且每条都返回 0。缺少结果、并行执行或之后又用工具，都会停在本步。",
        "The agent must finish with these checks, one at a time in order. Missing results, nonzero exits, overlapping or later tool calls block this step.")}</p>
      {items.map((item,i)=>{
        const label=c("检查命令","Check command")+" "+(i+1);
        const value=names[i];
        const error=item.trim() ? !value ? "invalidCheck" : names.indexOf(value)!==i ? "duplicateCheck" : "" : "";
        const errorId=prefix+"-"+i;
        return <div key={i}>
          <div className={v.edit}>
            <span className={s.meta}>{i+1}.</span>
            <input aria-label={label} placeholder="node --test proof.test.mjs" value={item} maxLength={240}
              autoComplete="off" spellCheck={false} autoCapitalize="none" dir="ltr" aria-invalid={!!error}
              aria-describedby={error ? errorId : undefined} onChange={e=>replace(i,e.currentTarget.value)} />
            {items.length>1 && <div className={s.row}>
              <Action label={c("上移","Move up")+" "+label} icon="arrowup" disabled={!i} onClick={()=>move(i)} />
              <Action label={c("移除","Remove")+" "+label} icon="delete" onClick={()=>change(items.filter((_,n)=>i!==n))} />
            </div>}
          </div>
          {error && <span className={v.error} id={errorId}>{localError(error,c)}</span>}
        </div>;
      })}
      <div className={s.row}>
        <select value="" aria-label={c("选择常用命令","Choose common check")} disabled={full && blank<0}
          onChange={e=>blank>=0 ? replace(blank,e.target.value) : change([...items,e.target.value])}>
          <option value="" disabled>{c("选择常用命令","Choose common check")}</option>
          {presets.map(cmd=><option key={cmd} disabled={names.includes(cmd)}>{cmd}</option>)}
        </select>
        <Button small icon="plus" disabled={full || blank>=0} onClick={()=>change([...items,""])}>
          {c("添加命令","Add check")} · {items.length}/{checkLimit}
        </Button>
      </div>
      <p className={s.meta}>{c("仅支持可识别的测试、类型、格式和差异检查。项目脚本可以执行代码，请先检查项目。沿用会话的工具权限。","Use a supported test, type, lint or diff check. Project scripts may run code. Review the project and existing tool permissions.")}</p>
    </div>}
  </div>;
}
