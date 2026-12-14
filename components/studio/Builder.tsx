"use client";

import { useRef, useState } from "react";
import { fieldTypes, stepTypes, type Blueprint, type Field, type Step, type StepKind } from "@/lib/studio/types";
import { moveItem, moveStep, updateField } from "@/lib/studio/author";
import { AliIcon } from "../AliIcon";
import { useStudio } from "./state";
import { Action, Button, Choice, Heading, s } from "./UI";
import { fieldName, stepLabel, steps } from "./labels";
import { FieldInput } from "./Forms";
import { CheckEditor } from "./verification/CheckEditor";
import { ConditionEditor } from "./Condition";
import b from "./builder.module.css";

interface OrderProps { index: number; length: number; move: (to?: number) => void; name: string }
function Order({ index, length, move, name }: OrderProps) {
  const { c } = useStudio();
  return <div className={b.order}>
    <Action icon="arrowup" label={c("上移", "Move up") + " " + name} disabled={!index} onClick={() => move(index - 1)} />
    <Action icon="arrowdown" label={c("下移", "Move down") + " " + name} disabled={index + 1 === length} onClick={() => move(index + 1)} />
    <Action icon="delete" label={c("移除", "Remove") + " " + name} onClick={() => move()} />
  </div>;
}

type BuilderProps = { spec: Blueprint; change: (value: Blueprint) => void };
function Rename({ field, index, change }: { field: Field; index: number; change: (next: Partial<Field>) => void }) {
  const { c } = useStudio();
  const [editing, set] = useState<string>();
  return <input aria-label={c("参数名称 ", "Field name ") + (index + 1)} placeholder={c("参数名称", "Field name")}
    value={editing ?? field.name} maxLength={40}
    onChange={event => set(event.target.value)}
    onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
    onBlur={e => {
      if (editing !== undefined) change({ name: e.target.value.trim() });
      set(undefined);
    }} />;
}
export function FieldsBuilder({ spec, change }: BuilderProps) {
  const { c } = useStudio();
  const [open, setOpen] = useState<number | null>(null);
  const fields = spec.fields;
  function add() {
    let index = fields.length + 1;
    const title = c("参数 ", "Field ");
    while (fields.some(f => f.name === title + index)) index++;
    setOpen(fields.length);
    change({ ...spec, fields: [...fields, { name: title + index, kind: "text", required: true }] });
  }
  return <div className={s.stack}>
    <Heading actions={<Button small icon="plus" onClick={add} disabled={fields.length >= 24}>{c("添加参数", "Add field")}</Button>}>
      {c("每次要填什么", "Inputs for each run")}
    </Heading>
    {fields.length === 0 && <p className={s.hint}>{c("可以不设参数，直接执行固定步骤。", "Leave this empty to run fixed steps.")}</p>}
    <div className={s.short}>
      {fields.map((field, i) => {
        const patch = (v: Partial<Field>) => change(updateField(spec, i, v));
        const expanded = i === open;
        return <div className={b.field} key={i} data-expanded={expanded}>
          <div className={b.fieldHead}>
            <Action icon={expanded ? "chevron-down" : "chevron-right"} label={c("参数设置", "Field settings") + " " + field.name}
              aria-expanded={expanded} onClick={() => setOpen(expanded ? null : i)} />
            <Rename field={field} index={i} change={patch} />
            <select value={field.kind} aria-label={c("类型 ", "Field type ") + (i + 1)} onChange={e => {
              const kind = e.target.value as Field["kind"];
              patch({ kind, choices: kind === "choice" ? [] : undefined, initial: "",
                nonnegative: undefined, whole: undefined, total: undefined });
              setOpen(i);
            }}>
              {fieldTypes.map(t => <option key={t} value={t}>{fieldName(t, c)}</option>)}
            </select>
            <Order index={i} name={field.name} length={fields.length} move={to => {
              change({ ...spec, fields: moveItem(fields,i,to) });
              setOpen(to ?? null);
            }} />
          </div>
          {expanded && <div className={s.stack + " " + b.fieldBody}>
            {field.kind === "choice" && <label className={s.field}><span>{c("选项，每行一个", "Options, one per line")}</span>
              <textarea aria-label={c("选项，每行一个", "Options, one per line")} rows={4} value={(field.choices ?? []).join("\n")} onChange={e => patch({ choices: e.target.value.split("\n") })} />
            </label>}
            <label className={s.field}>
              <span>{c("默认值", "Default value")}</span>
              <FieldInput field={{ ...field, hint: "" }} value={field.initial ?? ""} onChange={initial => patch({ initial })} />
            </label>
            <label className={s.field}><span>{c("填写提示", "Hint")}</span>
              <input maxLength={250} value={field.hint ?? ""} onChange={e => patch({ hint: e.target.value })} />
            </label>
            <Choice checked={!!field.required} onChange={required => patch({ required })}>{c("必填", "Required")}</Choice>
            {field.kind === "number" && <>
              <Choice checked={!!field.whole} onChange={whole => patch({ whole })}>
                {c("只允许整数", "Integers only")}
              </Choice>
              <Choice checked={!!field.nonnegative} onChange={nonnegative => patch({ nonnegative })}>
                {c("不允许负数", "No negative numbers")}
              </Choice>
              <Choice checked={field.total !== false} onChange={total => patch({ total })}>
                {c("在记录中显示合计与平均值", "Show total and average in entries")}
              </Choice>
            </>}
          </div>}
        </div>;
      })}
    </div>
  </div>;
}

function StepEditor({ spec, index, change }: BuilderProps & { index: number }) {
  const { c } = useStudio();
  const step = spec.steps[index];
  const text = useRef<HTMLTextAreaElement>(null);
  const patch = (v: Partial<Step>) => change({ ...spec, steps: spec.steps.map((s,i) => index === i ? { ...s, ...v } : s) });
  const choices: [string,string][] = [
    ...spec.fields.filter(f => f.name.trim()).map(f => [f.name, f.name] as [string,string]),
    ...(index > 0 ? [["@last",c("上一步", "Previous")]] as [string,string][] : []),
    ["@input", c("全部输入", "All inputs")], ["@date", c("今天", "Date")],
    ["@event", c("触发内容", "Event")], ["@rows", c("最近记录", "Recent entries")],
    ...spec.steps.slice(0,index).map((s,i) => ["@" + (i + 1), (i + 1) + " · " + s.title] as [string,string]),
  ];
  const bodyLabel = step.kind === "check" ? c("相对路径", "Relative path") : step.kind === "record" ? c("记录备注", "Entry note") : c("步骤内容", "Step content");
  return <div className={s.stack + " " + b.stepBody}>
    <div className={s.pair}>
      <label className={s.field}><span>{c("步骤类型", "Action")}</span>
        <select value={step.kind} onChange={e => {
          const kind = e.target.value as StepKind;
          patch({ kind, checks:undefined, contains: undefined, column: undefined, role:kind === "prompt" || kind === "agent" ? step.role : undefined,
            title: step.title === stepLabel(step.kind,c) ? stepLabel(kind,c) : step.title });
        }}>
          {stepTypes.map(t => <option key={t} value={t}>{stepLabel(t,c)}</option>)}
        </select>
      </label>
      <label className={s.field}><span>{c("步骤名称", "Step name")}</span>
        <input value={step.title} maxLength={100} onChange={e => patch({ title: e.target.value })} />
      </label>
    </div>
    <label className={s.field}>
      <span>{bodyLabel}</span>
      <textarea aria-label={bodyLabel} ref={text} rows={["harmony","check","calculate","record"].includes(step.kind) ? 2 : 5} maxLength={10000}
        value={step.text} onChange={e => patch({ text: e.target.value })} />
      <span className={s.hint}>{c(steps[step.kind][3], steps[step.kind][4])}</span>
    </label>
    <div className={b.variables}>
      <span className={s.meta}>{c("插入", "Insert")}</span>
      {choices.map(([name, title],i) => <button key={i} type="button" title={"{{" + name + "}}"} onClick={() => {
        const area = text.current;
        if (!area) return;
        const insert = "{{" + name + "}}";
        const start = area.selectionStart ?? area.value.length, end = area.selectionEnd ?? start;
        patch({ text: step.text.slice(0, start) + insert + step.text.slice(end) });
        area.focus();
        requestAnimationFrame(() => area.setSelectionRange(start + insert.length, start + insert.length));
      }}>{title}</button>)}
    </div>
    {step.kind === "check" && <label className={s.field}>
      <span>{c("文件应包含的文字，留空只检查文件", "Expected text, optional")}</span>
      <input value={step.contains || ""} maxLength={500} onChange={e => patch({ contains: e.target.value })} />
    </label>}
    {step.kind === "calculate" && <label className={s.field}>
      <span>{c("结果列名称（可选）", "Result column (optional)")}</span>
      <input value={step.column || ""} disabled={!!step.when && !step.column} onChange={e => patch({ column: e.target.value })} maxLength={40} />
      <span className={s.meta}>{c("填写后，后续「保存记录」会写入数值列，手动修改输入时自动重算。只支持引用数字参数。", "Following save steps keep this as a numeric column and recalculate on edits. Use numeric fields only.")}</span>
    </label>}
    {(step.kind === "prompt" || step.kind === "agent") && <label className={s.field}>
      <span>{c("步骤角色（可选）","Role (optional)")}</span>
      <input value={step.role || ""} maxLength={40} placeholder={c("例如 主笔、审校","e.g. Writer, Reviewer")}
        onChange={e=>patch({role:e.target.value})} />
      <span className={s.meta}>{c("在「连接与用量」中为角色选择助手和模型。同名角色共用一份设置。","Assign assistants and models under Connections. Steps with the same role share that setting.")}</span>
    </label>}
    {step.kind==="agent" && <CheckEditor step={step} change={checks=>patch({checks})} />}
    {!step.checks?.length && <ConditionEditor spec={spec} index={index} change={when => patch({when})} />}
  </div>;
}

export function StepsBuilder({ spec, change }: BuilderProps) {
  const { c } = useStudio();
  const [open, setOpen] = useState<number | null>(0);
  const [add, setAdd] = useState<StepKind>("text");
  const [insert, setInsert] = useState<number>();
  function append(kind: StepKind) {
    const index = insert ?? spec.steps.length;
    const last: Step = { kind, title: stepLabel(kind,c), text: kind === "record" || kind === "check" || kind === "calculate" ? "" :
      kind === "harmony" ? "{{@event}}" : index ? "{{@last}}" : "{{@input}}" };
    const next = [...spec.steps, last];
    change({ ...spec, steps: index === spec.steps.length ? next : moveStep(next,next.length-1,index) });
    setOpen(index);
    setInsert(undefined);
  }
  return <div className={s.stack}>
    <Heading>{c("按顺序执行", "Run in order")}</Heading>
    <p className={s.hint}>{c("点击步骤编辑。用「插入」引用参数或前面步骤的结果。「最近记录」需在「连接与用量」里选择引用列。", "Edit each step and insert inputs or earlier results. Select columns for recent entries under Connections.")}</p>
    <div className={s.short}>
      {spec.steps.map((step, i) => <div key={i} className={b.step} data-expanded={open === i}>
        <div className={b.stepHead}>
          <button type="button" aria-expanded={open === i} onClick={() => setOpen(i === open ? null : i)}>
            <span className={b.index}>{i + 1}</span>
            <AliIcon name={steps[step.kind][0]} size={16} />
            <span className={s.grow + " " + s.cut}>{step.title || stepLabel(step.kind,c)}</span>
            {step.when && <AliIcon name="branch-network" size={14} />}
            <span className={s.meta}>{stepLabel(step.kind,c)}</span>
          </button>
          <Order index={i} name={step.title} length={spec.steps.length} move={to => {
            change({ ...spec, steps: moveStep(spec.steps,i,to) });
            setOpen(to ?? null);
            setInsert(undefined);
          }} />
        </div>
        {open === i && <StepEditor spec={spec} change={change} index={i} />}
      </div>)}
    </div>
    <div className={b.add}>
      <select aria-label={c("插入位置", "Insert at")} value={insert ?? "end"} onChange={e => setInsert(e.target.value === "end" ? undefined : Number(e.target.value))}>
        <option value="end">{c("末尾", "At end")}</option>
        {spec.steps.map((step,i) => <option key={i} value={i}>{c("在第 ", "Before step ")}{i + 1}{c(" 步前", "")}</option>)}
      </select>
      <select aria-label={c("新增步骤类型", "New action type")} value={add} onChange={e => setAdd(e.target.value as StepKind)}>
        {stepTypes.map(t => <option key={t} value={t}>{stepLabel(t,c)}</option>)}
      </select>
      <Button icon="plus" onClick={() => append(add)} disabled={spec.steps.length >= 24}>{c("添加步骤", "Add step")}</Button>
    </div>
  </div>;
}
