"use client";

import { comparisons, type Blueprint, type Condition, type Values } from "@/lib/studio/types";
import { matches, needsValue, numericCondition } from "@/lib/studio/conditions";
import { AliIcon } from "../AliIcon";
import { useStudio, type Copy } from "./state";
import { Choice, s } from "./UI";
import b from "./builder.module.css";

function operator(op: Condition["op"], c: Copy) {
  return {
    eq:c("等于","equals"), neq:c("不等于","does not equal"), contains:c("包含","contains"),
    excludes:c("不包含","excludes"), empty:c("为空","is empty"), present:c("不为空","is filled"),
    gt:c("大于","greater than"), gte:c("大于等于","at least"), lt:c("小于","less than"), lte:c("小于等于","at most"),
  }[op];
}

function choices(spec: Blueprint, index: number, c: Copy) {
  return [
    ...spec.fields.filter(f => f.name.trim()).map(f => ({slot:f.name.trim(),label:f.name})),
    ...spec.steps.slice(0,index).map((step,i) => ({slot:"@"+(i+1),label:(i+1)+" · "+step.title})),
    ...(index ? [{slot:"@last",label:c("上一项实际结果","Last executed result")}] : []),
    {slot:"@event",label:c("触发内容","Event")},{slot:"@date",label:c("运行日期","Run date")},
  ];
}

export function conditionLabel(spec: Blueprint, index: number, condition: Condition, c: Copy) {
  const name = choices(spec,index,c).find(v => v.slot === condition.slot)?.label || condition.slot;
  const label = [name,operator(condition.op,c),condition.value].filter(Boolean).join(" ");
  return c("仅当 " + label,"Only if " + label);
}

export function ConditionLine({ spec, index, values }: {spec: Blueprint; index: number; values?: Values}) {
  const { c } = useStudio();
  const when = spec.steps[index].when;
  if (!when) return null;
  const field = spec.fields.find(f => f.name.trim() === when.slot);
  const result = values && field ? matches(when,values[field.name] ?? field.initial ?? "") : undefined;
  return <div className={b.conditionLine} data-condition={result === undefined ? "pending" : result ? "run" : "skip"}>
    <AliIcon name="branch-network" size={14} />
    <span className={s.grow}>{conditionLabel(spec,index,when,c)}</span>
    {values && <strong>{result === undefined ? c("运行时判断","At runtime") : result ? c("将执行","Will run") : c("将跳过","Will skip")}</strong>}
  </div>;
}

export function ConditionEditor({spec,index,change}: {spec:Blueprint;index:number;change:(when?: Condition) => void}) {
  const {c} = useStudio();
  const {when,column} = spec.steps[index];
  const options = choices(spec,index,c);
  const field = (slot?:string) => spec.fields.find(f => f.name.trim() === slot);
  const target = field(when?.slot);
  function reset(slot:string,op?:Condition["op"]) {
    const choices = field(slot)?.choices;
    const test = op ?? (choices?.length ? "eq" : "present");
    change({slot,op:test,...(needsValue(test) ? {value:choices?.[0] ?? ""} : {})});
  }
  return <div className={s.short}>
    <Choice checked={!!when} disabled={!!column && !when} onChange={on => on ? reset(options[0].slot) : change()}>
      {c("满足条件时才执行","Run only when a condition is met")}
    </Choice>
    {!!column && <span className={s.meta}>{c("计算结果列会随记录重算，始终执行。","Calculated columns always run so that edits can recalculate them.")}</span>}
    {when && <div className={s.shade + " " + s.short}>
      <div className={s.pair}>
        <label className={s.field}>
          <span>{c("判断依据","Compare")}</span>
          <select value={when.slot} onChange={e => reset(e.target.value)}>
            {!options.some(v => v.slot === when.slot) && <option value={when.slot} disabled>{c("请重新选择","Choose again")}</option>}
            {options.map(({slot,label},i) => <option key={i} value={slot}>{label}</option>)}
          </select>
        </label>
        <label className={s.field}>
          <span>{c("条件","Condition")}</span>
          <select value={when.op} onChange={e => reset(when.slot,e.target.value as Condition["op"])}>
            {comparisons.map(op => <option key={op} value={op} disabled={!!target && target.kind !== "number" && numericCondition(op)}>
              {operator(op,c)}
            </option>)}
          </select>
        </label>
      </div>
      {needsValue(when.op) && <label className={s.field}>
        <span>{c("比较值","Value")}</span>
        {target?.kind === "choice" && ["eq","neq"].includes(when.op) ?
          <select value={when.value ?? ""} onChange={e => change({...when,value:e.target.value})}>
            {!target.choices?.includes(when.value ?? "") && <option value={when.value ?? ""} disabled>{c("请选择","Select an option")}</option>}
            {target.choices?.map((item,i) => <option key={i} value={item}>{item}</option>)}
          </select> :
          <input type={numericCondition(when.op) ? "number" : "text"} step="any" value={when.value ?? ""} maxLength={500}
            onChange={e => change({...when,value:e.target.value})} />}
      </label>}
      <p className={s.meta}>{c("跳过时不写入记录，也不消耗模型步数。按编号引用已跳过的步骤会得到空文本，上一步取最近执行的结果。",
        "Skipped actions save no entry and use no AI steps. Their numbered results are empty. Previous means the last executed result.")}</p>
    </div>}
  </div>;
}
