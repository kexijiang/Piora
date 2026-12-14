"use client";

import { useState } from "react";
import { scenarioInputs } from "@/lib/studio/scenario-inputs";
import { localReceiver, relayFields, shareableResult } from "@/lib/studio/relay-policy";
import type { CompletionTrigger, Rule, RuleView, Source, StudioApp, Trigger } from "@/lib/studio/types";
import { post } from "./client";
import { freshValues, useRequest, useStudio, type Copy, type Page } from "./state";
import { localError, stamp, triggerLabel } from "./labels";
import { Button, Choice, Confirm, Empty, Glyph, Heading, Notice, Problem, Title, s } from "./UI";
import { ExecutionInfo, InputFields, needsProject, uses } from "./Forms";
import { sourceCaption } from "./folders/locations";
import { RelaySettings, RelayStatus } from "./Relay";
import { History } from "./Tasks";

type Schedule = Extract<Trigger, { kind:"time" }>;
function defaultTrigger(kind: Trigger["kind"], app: StudioApp): Trigger {
  if (kind === "time") return { kind, frequency: "daily", time: "09:00", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" };
  if (kind === "file") return { kind, path: "" };
  if (kind === "completed") return { kind, appId:"", sourceRevision:0,field:relayFields(app.spec)[0]?.name ?? "",mode:"review" };
  if (kind === "entries") return { kind, appId: "" };
  if (kind === "source") return { kind, sourceId: app.binding.sources[0] || "" };
  return { kind };
}
function frequency(v: Schedule["frequency"], c: Copy) {
  return { hourly: c("每小时", "Hourly"), daily: c("每天","Daily"), weekdays: c("工作日（周一到周五）","Monday to Friday"), weekly: c("每周一","Every Monday") }[v];
}
function describe(t: Trigger, c: Copy, sources: readonly Source[]) {
  if (t.kind === "source") {
    const item = sources.find(s => s.id === t.sourceId);
    return triggerLabel(t.kind,c) + " · " + (item ? sourceCaption(item) : c("资料已移除","Source removed"));
  }
  if (t.kind === "time") return frequency(t.frequency,c) + " · " + (t.frequency === "hourly" ? t.time.slice(3) + c(" 分", " min") : t.time) + " · " + t.timezone;
  return triggerLabel(t.kind,c) + (t.kind === "file" ? " · " + t.path : "");
}
function RuleItem({ rule }: { rule: RuleView }) {
  const { c, lang, state, go } = useStudio();
  const [expand, toggle] = useState(false);
  const op = useRequest();
  const app = state.apps.find(a => a.id === rule.appId);
  const change = (action: "rule.remove" | "rule.disable") =>
    void op.execute(signal => post(action,{ id: rule.id,revision: rule.revision },signal));
  return <article className={s.box + " " + s.stack}>
    <div className={s.line}>
      <Glyph icon={app?.spec.icon ?? "list"} />
      <div className={s.grow}>
        <h3>{rule.name}</h3>
        <div className={s.meta}>{app?.spec.title} · v{rule.appRevision} · {describe(rule.trigger,c,state.sources)}</div>
      </div>
      <span className={s.badge} data-status={rule.enabled ? "completed" : "paused"}><i />{rule.enabled ? c("已启用", "Enabled") : c("已暂停","Paused")}</span>
    </div>
    <div className={s.row}>
      {!!rule.last && <span className={s.hint}>{c("上次触发", "Last run")} · {stamp(rule.last,lang)}</span>}
      {!!rule.next && rule.enabled && <span className={s.hint}>{c("下次", "Next")} · {stamp(rule.next,lang)}</span>}
      <span className={s.meta}>{c("每天最多 ", "Daily limit ")}{rule.dayLimit}{c(" 次", "")}</span>
    </div>
    {rule.trigger.kind === "harmony" && !!rule.scenario?.fields.length && <p className={s.hint}>
      {c("新记录编号自动填入", "New record ID fills")} · {rule.scenario.fields.join(" / ")}
    </p>}
    <RelayStatus rule={rule} />
    {rule.issue && <Notice warning={rule.issue!=="relayWaiting"}>{localError(rule.issue,c)}</Notice>}
    <Problem error={op.error} />
    <div className={s.row}>
      <Button small variant="plain" icon="history" aria-expanded={expand} onClick={() => toggle(!expand)}>{c("执行记录", "History")}</Button>
      <span className={s.grow} />
      <Confirm variant="danger" small icon="delete" disabled={op.busy} onConfirm={() => change("rule.remove")}
        prompt={rule.pending ? c("移除规则并清空等待传递的结果？已有任务会保留。","Remove the trigger and clear its queue? Existing runs will stay.") :
          c("移除规则？已产生的任务会保留。", "Remove this trigger? Existing runs will stay.")}>{c("移除", "Remove")}</Confirm>
      {rule.enabled && (rule.pending ?
        <Confirm small icon="pause" disabled={op.busy} onConfirm={()=>change("rule.disable")} prompt={c("暂停并清空等待传递的结果？已生成的任务会保留。","Pause and clear pending transfers? Existing tasks stay.")}>{c("暂停规则","Pause trigger")}</Confirm> :
        <Button small icon="pause" disabled={op.busy} onClick={() => change("rule.disable")}>{c("暂停规则", "Pause trigger")}</Button>)}
      <Button small icon="edit" disabled={app?.archived || op.busy} onClick={() => go({ view:"rule", id:rule.id, appId: rule.appId })}>
        {rule.enabled ? c("编辑规则", "Edit trigger") : c("核对并启用", "Review and enable")}
      </Button>
    </div>
    {expand && <History ruleId={rule.id} />}
  </article>;
}
export function Rules() {
  const { c, state, go, settings } = useStudio();
  const hasApps = state.apps.some(a => !a.archived);
  return <div className={s.section}>
    <Title title={c("自动执行", "Triggers")}
      subtitle={c("在 Piora 运行期间监听时间和事件，每次触发都保留任务记录。", "Check schedules and events while Piora is running. Each trigger creates a task record.")}
      actions={<>
        <Button variant="plain" icon="calendar" onClick={() => settings("automations")}>{c("对话定时任务", "Chat schedules")}</Button>
        {hasApps && <Button variant="primary" icon="plus" onClick={() => go({ view:"rule" })}>{c("新建规则", "New trigger")}</Button>}
      </>} />
    {state.rules.length ? state.rules.map(item => <RuleItem key={item.id} rule={item} />) :
      <Empty icon="zap" title={c("让常用应用按需运行", "Run your apps when needed")}
        action={!hasApps && <Button variant="primary" onClick={() => go({ view:"new" })}>{c("创建应用", "Create an app")}</Button>}>
        {c("可以每天生成一份报告，也可以在文件、资料或记录变化后启动检查。", "Generate reports daily or check changes to files, sources or entries.")}
      </Empty>}
    {!!state.rules.length && <p className={s.meta}>{c("暂停或移除只影响后续触发。已有任务请在「任务」中处理。", "Pausing or removing a trigger affects future runs. Manage existing runs in Tasks.")}</p>}
  </div>;
}

function TriggerSettings({ app, trigger, change }: { app: StudioApp; trigger: Trigger; change: (value: Trigger) => void }) {
  const { c, state } = useStudio();
  const kinds: Trigger["kind"][] = ["time","completed","file","git","source","entries","harmony"];
  const sources = state.sources.filter(s => app.binding.sources.includes(s.id));
  const others = state.apps.filter(a => a.id !== app.id && !a.archived);
  return <div className={s.stack}>
    <label className={s.field}>
      <span>{c("触发条件", "Trigger")}</span>
      <select value={trigger.kind} onChange={e => change(defaultTrigger(e.target.value as Trigger["kind"],app))}>
        {kinds.map(kind => <option value={kind} key={kind} disabled={kind === "harmony" && !state.desktop}>{triggerLabel(kind,c)}</option>)}
      </select>
    </label>
    {trigger.kind === "time" ? <>
      <div className={s.pair}>
        <label className={s.field}><span>{c("频率", "Frequency")}</span>
          <select value={trigger.frequency} onChange={e => change({ ...trigger, frequency:e.target.value as Schedule["frequency"] })}>
            {(["hourly","daily","weekdays","weekly"] as const).map(f => <option value={f} key={f}>{frequency(f,c)}</option>)}
          </select>
        </label>
        <label className={s.field}><span>{trigger.frequency === "hourly" ? c("每小时第几分钟", "Minute") : c("时间", "Time")}</span>
          {trigger.frequency === "hourly" ?
            <select value={trigger.time.slice(3)} onChange={e => change({ ...trigger,time:"00:" + e.target.value })}>
              {Array.from({length:60},(_,i) => String(i).padStart(2,"0")).map(v => <option key={v} value={v}>{v}</option>)}
            </select> :
            <input type="time" value={trigger.time} required onChange={e => change({ ...trigger, time:e.target.value })} />}
        </label>
      </div>
      <span className={s.meta}>{trigger.timezone} · {c("错过多次只补一次。当地时钟跳过的时刻不执行，重复的时刻只执行第一次。", "Missed runs are combined. Skipped local times are omitted and repeated times run only once, at the first occurrence.")}</span>
    </> : trigger.kind === "completed" ? <RelaySettings app={app} trigger={trigger} change={change} /> : <>
      {trigger.kind === "file" && <label className={s.field}><span>{c("文件或目录相对路径", "Relative file or folder path")}</span>
        <input required value={trigger.path} placeholder="docs/guide.md" onChange={e => change({ ...trigger,path:e.target.value })} maxLength={1024} />
        <span className={s.meta}>{c("目录只检查直接子项。", "Only direct children of a folder are checked.")}</span>
      </label>}
      {trigger.kind === "source" && <label className={s.field}><span>{c("已关联的资料", "Linked source")}</span>
        <select required aria-label={c("已关联的资料","Linked source")} value={trigger.sourceId} onChange={e => change({ ...trigger,sourceId:e.target.value })}>
          <option value="">{c("选择资料", "Select source")}</option>
          {sources.map(item => <option value={item.id} key={item.id} title={item.project}>{sourceCaption(item)}</option>)}
        </select>
        <span className={s.meta}>{c("项目文件发生变化时，同时刷新已提取的资料。", "Linked project files are re-indexed on change.")}</span>
      </label>}
      {trigger.kind === "entries" && <label className={s.field}><span>{c("观察哪个应用", "Watch this app")}</span>
        <select required value={trigger.appId} onChange={e => change({ ...trigger,appId:e.target.value })}>
          <option value="">{c("选择其他应用", "Choose another app")}</option>
          {others.map(item => <option value={item.id} key={item.id}>{item.spec.title}</option>)}
        </select>
      </label>}
      <p className={s.meta}>{c("以启用时的状态为起点，约每 15 秒检查一次。同一规则 60 秒内的变化会合并。", "Starts with the current state and checks about every 15 seconds. Combines changes within 60 seconds.")}</p>
    </>}
  </div>;
}

function RuleForm({ selected, rule, relay }: { selected: StudioApp; rule?: RuleView; relay?: CompletionTrigger }) {
  const { c, go, toast, state } = useStudio();
  const [app] = useState(selected);
  const [existing] = useState(rule);
  const [name, rename] = useState(existing?.name ?? app.spec.title);
  const [trigger, setTrigger] = useState<Trigger>(() => {
    const t=existing?.trigger ?? relay ?? defaultTrigger("time",app);
    return t.kind==="completed" && t.mode==="local" && !localReceiver(app.spec) ? {...t,mode:"review"} : t;
  });
  const [inputs, set] = useState(() => freshValues(app.spec, existing?.inputs));
  const [limit, setLimit] = useState(existing?.dayLimit ?? 4);
  const [ack, approve] = useState(false);
  const request = useRequest();
  const missingProject = (!app.binding.project && (needsProject(app.spec) || ["git","file"].includes(trigger.kind)));
  const missingSources = (!app.binding.sources.length && (uses(app.spec,"search") || trigger.kind === "source"));
  const conflict = selected.revision !== app.revision || rule?.revision !== existing?.revision;
  const receiver = trigger.kind === "completed" ? trigger : undefined;
  const invalidRelay = receiver && (!state.apps.some(a=>!a.archived && a.id!==app.id && a.id===receiver.appId &&
    a.revision===receiver.sourceRevision && shareableResult(a.spec)) || !relayFields(app.spec).some(f=>f.name===receiver.field));
  const journal = trigger.kind === "harmony" ? scenarioInputs(app.spec) : undefined;
  const dynamic = receiver ? [receiver.field] : journal ?? [];
  const fields = app.spec.fields.filter(f => !dynamic.includes(f.name));
  function submit() {
    if (invalidRelay || journal === null || conflict || !ack) return;
    void request.execute(signal => post<Rule>("rule.enable", {
      id: existing?.id, revision:existing?.revision, appId: app.id,appRevision:app.revision, authorize:ack, name, trigger, dayLimit:limit,
      inputs:Object.fromEntries(Object.entries(inputs).filter(([key])=>!dynamic.includes(key))),
    }, signal), () => { toast(c("规则已启用", "Trigger enabled")); go({ view:"rules" },true); });
  }
  return <form className={s.section} onSubmit={e => { e.preventDefault(); submit(); }} onChange={() => approve(false)}>
    <div className={s.pair}>
      <label className={s.field}><span>{c("规则名称", "Trigger name")}</span><input required value={name} maxLength={100} onChange={e => rename(e.target.value)} /></label>
      <label className={s.field}><span>{c("每日触发上限", "Daily limit")}</span>
        <input min={1} max={48} step={1} type="number" required value={limit || ""} onChange={e => setLimit(Number(e.target.value))} />
      </label>
    </div>
    <TriggerSettings app={app} trigger={trigger} change={setTrigger} />
    <section className={s.stack}>
      {trigger.kind === "harmony" && (journal === null ? <Notice warning>
        {localError("scenarioBinding",c)}
        <Button small onClick={() => go({view:"editor",draft:app})}>{c("编辑应用", "Edit app")}</Button>
      </Notice> : <div className={s.short} data-scenario-inputs="">
        {!!journal?.length && <Heading>{c("新记录编号自动填入", "New record ID fills")} · {journal.join(" / ")}</Heading>}
        <p className={s.hint}>{c("只取启用后最近结束的一次场景，包括失败或中断。删除记录不会让旧场景再次触发。只读本机记录，不操作设备。",
          "Uses the most recent scenario that finishes after activation, including failures and interruptions. Deleting a record does not trigger an older one. Reads the local journal without controlling a device.")}</p>
      </div>)}
      {journal !== null && (!dynamic.length || fields.length > 0) && <>
        <Heading>{dynamic.length ? c("其余固定输入","Other fixed inputs") : c("每次使用的输入", "Inputs for each run")}</Heading>
        <InputFields spec={{...app.spec,fields}} values={inputs} change={set} />
      </>}
      <p className={s.hint}>{c("可在应用步骤中使用 {{@event}} 读取触发时间、相对路径、提交号、资料名、应用名或场景 ID。", "Use {{@event}} in steps to read the time, relative path, commit, source title, app name or scenario ID.")}</p>
    </section>
    <div className={s.box + " " + s.stack}>
      <Heading>{c("核对执行内容", "Review execution")} · v{app.revision}</Heading>
      <ExecutionInfo spec={app.spec} binding={app.binding} expanded />
      {rule?.pending && <Notice warning>{c("重新启用将清空等待传递的结果。已有任务会保留。","Re-enabling clears pending transfers. Existing tasks will stay.")}</Notice>}
      {conflict && <Notice warning>{c("应用或规则已经更新，请返回后重新打开。", "The app or trigger changed. Reopen this form.")}</Notice>}
      {(missingProject || missingSources) && <Notice warning>
        {c("请先打开应用补全项目或资料关联。", "Link a project or sources first.")}
        <Button small onClick={() => go({view:"editor",draft:app})}>{c("编辑应用", "Edit app")}</Button>
      </Notice>}
      <Notice>{c("上一项任务没有完成或停止时，下一次触发会等待。人工确认和工具审批仍然生效。", "New runs wait for earlier ones to finish or stop. User decisions and tool permissions still apply.")}</Notice>
      <div onChange={e => e.stopPropagation()}>
        <Choice checked={ack} onChange={approve}>{receiver?.mode==="review" ? c("已核对来源和接收步骤，允许生成待确认的任务。","I reviewed the source and destination and allow tasks to be prepared for my review.") : c("已核对输入和所有步骤，允许在上述条件下自动执行。", "I reviewed all inputs and steps and allow automatic execution under these conditions.")}</Choice>
      </div>
      <Problem error={request.error} />
      <div className={s.row + " " + s.end}>
        <Button type="submit" icon="zap" variant="primary" disabled={!ack || invalidRelay || journal === null || missingProject || missingSources || conflict || request.busy}>{c("启用规则", "Enable trigger")}</Button>
      </div>
    </div>
  </form>;
}
export function RuleEditor({ page }: { page: Extract<Page,{ view:"rule" }> }) {
  const { c, state } = useStudio();
  const choices = state.apps.filter(a => !a.archived);
  const rule = state.rules.find(r => r.id === page.id);
  const [appId, select] = useState(page.appId || choices[0]?.id);
  const selected = choices.find(a => a.id === appId);
  return <div className={s.stack}>
    <Title title={page.id ? c("核对自动执行规则", "Review trigger") : c("新建规则", "New trigger")} />
    <label className={s.field}><span>{c("执行哪个应用", "App to run")}</span>
      <select value={appId} onChange={e => select(e.target.value)} disabled={!!page.id}>
        {choices.map(a => <option key={a.id} value={a.id}>{a.spec.title}</option>)}
      </select>
    </label>
    {!selected || page.id && !rule ? <Notice warning>{c("应用或规则已不可用。", "The app or trigger is no longer available.")}</Notice> :
      <RuleForm key={selected.id} selected={selected} rule={rule} relay={selected.id===page.appId ? page.relay : undefined} />}
  </div>;
}
