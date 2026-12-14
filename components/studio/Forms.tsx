"use client";
import { Summary } from "./recent/Scope";

import { useId, useState } from "react";
import { numberIssue } from "@/lib/studio/validation";
import { filterSources, locationOf, sourceCaption } from "./folders/locations";
import type { Binding, Blueprint, Field, StepKind, Values } from "@/lib/studio/types";
import { modelStep } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { useRead, useStudio, useView } from "./state";
import { Button, Choice, Notice, Problem, SearchBox, s } from "./UI";
import { fieldName, localError, stamp, stepLabel, steps } from "./labels";
import { query } from "./client";
import { Verification } from "./verification/Verification";
import { ConditionLine } from "./Condition";

type FieldProps = { field: Field; value: string; onChange: (value: string) => void; required?: boolean; preview?: boolean };
export function FieldInput({ field, value, onChange, required, preview }: FieldProps) {
  const { c } = useStudio();
  const message = useId();
  const props = {
    value, required, "aria-label": field.name, name: field.name,
    placeholder: field.hint || (preview ? fieldName(field.kind, c) : undefined),
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>) => onChange(event.target.value),
  };
  if (field.kind === "choice") return <select {...props}>
    <option value="">{c("请选择", "Select")}</option>
    {field.choices?.map((choice, i) => <option key={i} value={choice}>{choice}</option>)}
  </select>;
  if (field.kind === "multiline") return <textarea rows={4} maxLength={12000} {...props} />;
  if (field.kind === "date") return <input type="date" {...props} />;
  if (field.kind === "number" && (field.whole || field.nonnegative)) {
    const issue = value && numberIssue(field, value);
    const error = issue ? localError(field.name + " · " + issue, c) : "";
    const hint = field.whole
      ? field.nonnegative ? c("0 或正整数", "Zero or a positive integer") : c("整数", "Integer")
      : c("0 或正数，可填小数", "Zero or a positive number, decimals allowed");
    return <>
      <input type="text" inputMode={field.whole && field.nonnegative ? "numeric" : "decimal"} maxLength={500}
        aria-invalid={!!error} aria-describedby={message} ref={node => node?.setCustomValidity(error)} {...props} />
      <span id={message} className={s.meta} aria-live="polite">{error ? <em>{error}</em> : hint}</span>
    </>;
  }
  return <input type="text" inputMode={field.kind === "number" ? "decimal" : undefined} maxLength={500} {...props} />;
}

type Scenario = {
  id: string; device: string; steps: number; passed: number; time: string;
  status: "passed" | "failed" | "running" | "interrupted" | "incomplete";
};
function ScenarioSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { c, lang, state } = useStudio();
  const { data, error, refresh } = useView<Scenario[]>(state.desktop ? "scenarios" : undefined, {});
  if (!state.desktop) return <Notice>{c("请在桌面端核验鸿蒙记录。", "Verify Harmony records in the desktop app.")}</Notice>;
  const labels = {
    passed: c("全部通过", "Passed"), failed: c("失败", "Failed"), running: c("执行中", "Running"),
    interrupted: c("已中断", "Interrupted"), incomplete: c("记录不完整", "Incomplete"),
  };
  const current = data?.find(item => item.id === value.trim());
  return <div className={s.short}>
    {error ? <Problem error={error} retry={refresh} /> : data && <>
      {data.length ? <select value={current?.id ?? ""} aria-label={c("选择场景记录", "Select scenario")} onChange={e => onChange(e.target.value)}>
        <option value="">{c("从本机场景记录中选择", "Pick from local scenarios")}</option>
        {data.map(row => <option key={row.id} value={row.id}>
          {stamp(Date.parse(row.time),lang)} · {row.device} · {row.passed}/{row.steps} · {labels[row.status]} · {row.id.slice(0,8)}
        </option>)}
      </select> : <p className={s.hint}>{c("尚无场景记录，请先在鸿蒙工作台执行场景。", "Run a scenario in Harmony first.")}</p>}
      <div className={s.row}>
        <Button small variant="plain" icon="sync" onClick={refresh}>{c("刷新场景记录", "Refresh records")}</Button>
        {current && <span className={s.meta} role="status">{current.device} · {current.passed}/{current.steps} · {labels[current.status]}</span>}
      </div>
    </>}
  </div>;
}

export function InputFields({ spec, values, change, preview = false }: {
  spec: Blueprint; values: Values; change: (values: Values) => void; preview?: boolean;
}) {
  const { c } = useStudio();
  if (!spec.fields.length) return <p className={s.hint}>{c("此应用无需填写参数。", "This app needs no inputs.")}</p>;
  return <div className={s.stack}>
    {spec.fields.map((field, i) => {
      const update = (v: string) => change({ ...values, [field.name]: v });
      return <div className={s.short} key={i}>
        <label className={s.field}>
          <span>{field.name || c("未命名参数", "Unnamed field")}{field.required && <em> *</em>}</span>
          <FieldInput field={field} value={values[field.name] ?? field.initial ?? ""} onChange={update} required={!preview && field.required} preview={preview} />
          {field.hint && ["choice", "date"].includes(field.kind) && <span className={s.meta}>{field.hint}</span>}
        </label>
        {!preview && spec.steps.some(s => s.kind === "harmony" && s.text.trim() === "{{" + field.name + "}}") && <ScenarioSelect value={values[field.name] ?? field.initial ?? ""} onChange={update} />}
      </div>;
    })}
  </div>;
}

export function ProjectSelect({ value, change, required }: { value?: string; change: (path?: string) => void; required?: boolean }) {
  const { c, projects } = useStudio();
  const choices = [...new Set(value ? [value, ...projects] : projects)];
  return <label className={s.field}>
    <span>{c("项目目录", "Project folder")}{required && <em> *</em>}</span>
    <select required={required} value={value || ""} title={value} onChange={e => change(e.target.value || undefined)}>
      <option value="">{required ? c("选择项目", "Select project") : c("不关联项目", "No project")}</option>
      {choices.map(p => <option key={p} value={p}>{p}</option>)}
    </select>
    {!choices.length && <span className={s.meta}>{c("在对话侧栏打开项目后，可在这里选择。", "Open a project from your chat sidebar to use it here.")}</span>}
  </label>;
}

type ModelItem = { id: string; provider: string; name: string; providerName?: string; isDefault?: boolean };
const modelId = (m: ModelItem) => m.provider + "/" + m.id;
/** Read the same local catalog used by the chat selector, without testing credentials. */
export function useAvailableModels(enabled: boolean, cwd?: string) {
  const result = useRead<{ modelList: ModelItem[]; modelError?: string }>(enabled ? "/api/models?" + query({ cwd }) : undefined);
  const list = result.data?.modelList ?? [];
  return { ...result, list, current: list.find(m => m.isDefault) ?? list[0] };
}

export function ModelSelect({ binding, update, people = true }: {
  binding: Binding; update: (change: Partial<Binding>) => void; people?: boolean;
}) {
  const { c, state, settings } = useStudio();
  const { data, error, refresh, list, current } = useAvailableModels(true, binding.project);
  const chosen = binding.model;
  return <div className={s.short}>
    {people && !!state.identities.length && <label className={s.field}>
      <span>{c("助手", "Assistant")}</span>
      <select value={binding.identity || ""} onChange={e => update({ identity: e.target.value || undefined })}>
        <option value="">{c("通用助手", "General assistant")}</option>
        {state.identities.map(i => <option key={i.id} value={i.id}>{i.name}{i.specialty ? " · " + i.specialty : ""}</option>)}
      </select>
      {binding.identity && <span className={s.meta}>{c("执行时会使用该助手的专长和可用记忆。", "Uses this assistant’s specialty and available memory during execution.")}</span>}
    </label>}
    <label className={s.field}>
      <span>{c("模型选择", "Model selection")}</span>
      <select value={chosen ? "id:" + chosen : binding.strategy} onChange={e => {
        const v = e.target.value;
        update(v.startsWith("id:") ? { model: v.slice(3), strategy: "default" } : { model: undefined, strategy: v as Binding["strategy"] });
      }}>
        <option value="default">{c("跟随默认", "Use default")}{binding.identity ? c(" · 优先助手偏好", " · Assistant first") : current ? " · " + current.name : ""}</option>
        <option value="economy">{c("成本优先", "Prefer lower price")}</option>
        <option value="context">{c("长文本优先", "Prefer longer context")}</option>
        {chosen && !list.some(m => modelId(m) === chosen) && <option value={"id:" + chosen}>{chosen}</option>}
        {!!list.length && <optgroup label={c("指定模型", "Choose a model")}>
          {list.map(m => <option key={modelId(m)} value={"id:" + modelId(m)}>{m.providerName || m.provider} / {m.name || m.id}</option>)}
        </optgroup>}
      </select>
    </label>
    {binding.strategy === "economy" && <div className={s.meta}>{c("按已知价格和 4∶1 的输入输出比例估算。缺少报价时使用默认选择。", "Compares known prices at a 4 to 1 input/output ratio. Uses defaults if prices are missing.")}</div>}
    <Problem error={error || data?.modelError} retry={refresh} />
    {data && (!list.length || (chosen && !list.some(m => modelId(m) === chosen))) && <div className={s.row}>
      <span className={s.meta}>{c("没有可用的所选模型", "No available matching model")}</span>
      <Button variant="soft" small icon="setting" onClick={() => settings("models")}>{c("配置模型", "Configure models")}</Button>
    </div>}
  </div>;
}
export function SourceChoices({ selected, change }: { selected: string[]; change: (value: string[]) => void }) {
  const { c, state, go } = useStudio();
  const [filter,setFilter] = useState("");
  const matches = filterSources(state.sources,filter);
  const additional = matches.filter(item=>!selected.includes(item.id));
  const missing = selected.filter(id => !state.sources.some(s => s.id === id));
  return <div className={s.short}>
    {(state.sources.length > 6 || !!filter || state.sources.some(r=>r.path)) && <div className={s.row}>
      <SearchBox value={filter} onChange={setFilter} placeholder={c("按名称或路径筛选","Filter by title or path")}/>
      {!!filter.trim() && !!additional.length && additional.length + selected.length <= 32 &&
        <Button small onClick={()=>change([...selected,...additional.map(s=>s.id)])}>
          {c("选中筛选结果","Select matches")} · {additional.length}
        </Button>}
    </div>}
    {!!filter && !matches.length && <span className={s.meta}>{c("没有符合条件的资料","No matching sources")}</span>}
    {state.sources.length > 0 && <div className={s.short} style={{ maxHeight: 200, overflow: "auto" }}>
      {matches.map(item => <Choice key={item.id} checked={selected.includes(item.id)}
        disabled={!selected.includes(item.id) && selected.length >= 32}
        onChange={on => change(on ? [...selected, item.id] : selected.filter(id => id !== item.id))}>
        {item.title} <span className={s.meta} title={item.project}>v{item.revision}{item.path && " · "+locationOf(item)}</span>
      </Choice>)}
    </div>}
    {!!missing.length && <Button small onClick={() => change(selected.filter(id => !missing.includes(id)))}>
      {c("移除失效引用", "Remove missing references")} · {missing.length}
    </Button>}
    <div className={s.row}>
      <span className={s.meta}>{c("已选 ", "Selected ")}{selected.length} / 32</span>
      <Button small variant="plain" icon="folder" onClick={() => go({ view:"folder" })}>{c("关联文件夹","Link a folder")}</Button>
      <Button small variant="plain" icon="plus" onClick={() => go({ view: "add-source" })}>{c("添加资料", "Add source")}</Button>
    </div>
  </div>;
}

export function uses(spec: Blueprint, kind: StepKind) {
  return spec.steps.some(step => step.kind === kind);
}
export function needsProject(spec: Blueprint) {
  return uses(spec, "check") || uses(spec, "agent");
}
export function StepsList({ spec, expanded, showText = true, values }: { spec: Blueprint; expanded?: boolean; showText?: boolean; values?: Values }) {
  const { c } = useStudio();
  return <div className={s.list}>{spec.steps.map((step, index) =>
    <div key={index} style={{ padding: "10px 0" }}>
      <div className={s.line}>
        <span className={s.meta}>{index + 1}</span>
        <AliIcon name={steps[step.kind][0]} size={16} />
        <span className={s.grow}>{step.title}{step.role && <span className={s.meta}> · {step.role}</span>}</span>
        <span className={s.meta}>{stepLabel(step.kind,c)}</span>
      </div>
      {step.when && <ConditionLine spec={spec} index={index} values={values} />}
      <Verification commands={step.checks} />
      {showText && !!(step.text || step.contains) && <div className={s.hint} style={{ margin: "6px 0 0 22px" }}>
        {expanded ? <pre>{step.text}</pre> : <details><summary>{c("查看内容", "Details")}</summary><pre>{step.text}</pre></details>}
        {step.contains && <p>{c("应包含 ", "Must contain ")}{step.contains}</p>}
      </div>}
    </div>)}</div>;
}

export function ExecutionInfo({ spec, binding, expanded, values }: { spec: Blueprint; binding: Binding; expanded?: boolean; values?: Values }) {
  const { c, state } = useStudio();
  const ai = spec.steps.filter(step => modelStep(step.kind));
  const person = state.identities.find(p => p.id === binding.identity);
  const refs = state.sources.filter(item => binding.sources.includes(item.id));
  return <div className={s.short}>
    {binding.project && <div className={s.hint}>{c("项目", "Project")} · {binding.project}</div>}
    {ai.length > 0 && <div className={s.hint}>
      {person ? person.name + " · " : ""}{binding.model || { default: c("默认模型", "Default model"), economy: c("成本优先", "Lower price"), context: c("长文本优先", "Long context") }[binding.strategy]}
      {" · "}{c("每次最多 ", "Up to ")}{binding.budget}{c(" 个模型步骤，含重试", " model steps including retries")}
    </div>}
    {refs.length > 0 && <div className={s.hint} data-execution-sources="">
      {c("检索范围", "Sources")} · {refs.length}
      {refs.map(r => <div key={r.id} title={r.project}><bdi>{sourceCaption(r)}</bdi> · v{r.revision}</div>)}
    </div>}
    {binding.roles?.map(role=><p key={role.name} className={s.hint}>
      {role.name} · {role.identity ? (state.identities.find(p=>p.id===role.identity)?.name || c("助手已不可用","Assistant unavailable")) : c("通用助手","General assistant")}
      {" · "}{role.model || {default:c("跟随默认","Use default"),context:c("长文本优先","Long context"),economy:c("成本优先","Lower cost")}[role.strategy]}
    </p>)}
    <Summary spec={spec} value={binding.recent}/>
    <StepsList spec={spec} expanded={expanded} values={values} />
    {ai.length > 0 && <Notice warning={uses(spec, "agent")}>
      {c("模型服务会收到步骤中引用的内容。", "Referenced content is sent to the model. ")}
      {uses(spec, "agent") && c("智能体会开启真实会话，可能调用多次模型和工具，沿用现有权限。", "An agent starts a real session. It may call tools and models multiple times under existing permissions.")}
    </Notice>}
  </div>;
}
