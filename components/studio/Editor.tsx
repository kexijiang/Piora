"use client";
import { readsRows } from "@/lib/studio/recent/policy";
import { RecentEditor,Summary } from "./recent/Scope";
import { useRef,useState } from "react";
import { appIcons, modelStep, type AppIcon, type Binding, type Blueprint, type StudioApp, type Usage, type Values } from "@/lib/studio/types";
import { parseBinding } from "@/lib/studio/validation";
import { clean } from "@/lib/studio/rehearsal/simulate";
import { TrialButton } from "./rehearsal/TrialButton";
import { relevantRoles } from "@/lib/studio/roles";
import { useRequest, useStudio, type Copy, type Draft } from "./state";
import { Button, Cost, Glyph, Heading, Notice, Problem, Switcher, Title, s } from "./UI";
import { InputFields, needsProject, ProjectSelect, SourceChoices, StepsList, uses } from "./Forms";
import { Assignments } from "./Assignments";
import { FieldsBuilder, StepsBuilder } from "./Builder";
import { forgetDraft, recalledDraft, rememberDraft } from "./drafts";
import { localError } from "./labels";
import { sameRequest,type Definition,type SuggestionBase } from "@/lib/studio/versions/compare";
import { BeforeSave,ImpactShortcut,savingImpact } from "./versions/BeforeSave";
import { Differences } from "./versions/Differences";
import { post } from "./client";
import b from "./builder.module.css";

function iconLabel(icon: AppIcon, c: Copy) {
  return { book: c("书签", "Book"), code: c("代码", "Code"), chart: c("统计", "Chart"), device: c("设备", "Device"),
    list: c("清单", "Checklist"), pen: c("写作", "Writing"), files: c("资料", "Files"), spark: c("智能", "Spark"),
    branch:c("条件分支","Branch"),team:c("协作","Team"),calendar:c("日历","Calendar") }[icon];
}
function Basics({ spec, change }: { spec: Blueprint; change: (spec: Blueprint) => void }) {
  const { c } = useStudio();
  return <div className={s.stack}>
    <label className={s.field}><span>{c("应用名称", "App name")} <em>*</em></span>
      <input placeholder={c("给应用起个名字", "Name your app")} autoComplete="off" value={spec.title} maxLength={80} onChange={e => change({ ...spec, title: e.target.value })} />
    </label>
    <label className={s.field}><span>{c("用途", "Description")}</span>
      <textarea aria-label={c("用途", "Description")} rows={2} value={spec.description} maxLength={500} placeholder={c("这个应用解决什么问题？", "What does this app do?")}
        onChange={e => change({ ...spec, description: e.target.value })} />
    </label>
    <div className={b.icon} role="group" aria-label={c("应用图标", "Icon")}>
      {appIcons.map(icon => <button type="button" key={icon} aria-label={iconLabel(icon,c)} title={iconLabel(icon,c)}
        aria-pressed={icon === spec.icon} onClick={() => change({ ...spec, icon })}><Glyph icon={icon} /></button>)}
    </div>
    <div className={s.divider} />
    <FieldsBuilder spec={spec} change={change} />
  </div>;
}

function Connections({ spec, binding, update }: { spec: Blueprint; binding: Binding; update: (value: Partial<Binding>) => void }) {
  const { c, openSession } = useStudio();
  const count = spec.steps.filter(step => modelStep(step.kind)).length;
  return <div className={s.section}>
    <RecentEditor spec={spec} value={binding.recent} change={recent=>update({recent})}/>
    <div className={s.short}>
      <Heading>{c("项目与来源", "Project and origin")}</Heading>
      <ProjectSelect value={binding.project} change={project => update({ project })} required={needsProject(spec)} />
      {binding.sourceSession && <div className={s.row}>
        <Button small icon="chat-bubble" onClick={() => openSession(binding.sourceSession!)}>{c("查看原会话", "Open original chat")}</Button>
        <Button small variant="plain" onClick={() => update({ sourceSession: undefined })}>{c("解除关联", "Unlink")}</Button>
      </div>}
    </div>
    <div className={s.short}>
      <Heading>{c("允许检索的资料", "Sources for search")}</Heading>
      <SourceChoices selected={binding.sources} change={sources => update({ sources })} />
      <p className={s.hint}>{c("添加「检索资料」步骤读取选中的原文。只有被模型步骤引用的结果才会发给模型。", "Add a search step to read these sources. Only results referenced in model steps are sent to the model.")}</p>
    </div>
    <div className={s.stack}>
      <Heading>{c("模型与用量", "Models and usage")}</Heading>
      <Assignments binding={binding} spec={spec} update={update} />
      <label className={s.field}><span>{c("每次执行允许的模型步骤数", "Model steps per run")}</span>
        <input type="number" min={1} max={50} step={1} value={binding.budget || ""} onChange={e => update({ budget: Number(e.target.value) })} />
      </label>
      <p className={s.hint}>{c("当前有 ", "Currently ")}{count}{c(" 个模型步骤。重试计入额度，额度耗尽会暂停。智能体一步内可多次请求模型，此处不限制金额。", " model steps. Retries count. Runs pause at the limit. Agents can make multiple calls per step. This is not a spending cap.")}</p>
      <label className={s.field}><span>{c("偏好语言", "Preferred language")}</span>
        <select value={binding.language} onChange={e => update({ language: e.target.value as Binding["language"] })}>
          <option value="zh-CN">简体中文</option><option value="en">English</option>
        </select>
      </label>
    </div>
  </div>;
}

function Preview({ spec,binding }: { spec: Blueprint;binding:Binding }) {
  const { c } = useStudio();
  const [values, set] = useState<Values>({});
  return <div className={s.short}>
    <div className={s.row}>
      <h3 className={s.grow}>{c("填写预览", "Form preview")}</h3>
      <Button small variant="plain" onClick={() => set({})}>{c("重置", "Reset")}</Button>
    </div>
    <div className={b.previewBody + " " + s.stack}>
      <div className={s.line}><Glyph icon={spec.icon} /><strong>{spec.title || c("未命名应用", "Untitled app")}</strong></div>
      {spec.description && <p className={s.hint}>{spec.description}</p>}
      <InputFields spec={spec} values={values} change={set} preview />
      <div className={s.short}>
        <TrialButton spec={spec} binding={binding} values={values}/>
        <div className={s.meta}>{c("推演流程不写入数据，不调用模型。保存后才能正式运行。","No writes or model calls in the preview. Save before a live run.")}</div>
      </div>
    </div>
    <StepsList spec={spec} showText={false} values={values} />
  </div>;
}

function checkPlan(spec: Blueprint) {
  return JSON.stringify(spec.steps.flatMap((step,i)=>step.checks?.length ? [[i,step.title,step.checks]] : []));
}
type Tab = "form" | "steps" | "connect";
export function Editor({ draft, initial, returnToDraft }: { draft: Draft; initial?: string; returnToDraft?:boolean }) {
  const { c, go, toast, state, back, settings } = useStudio();
  const [recalled] = useState(() => draft.draftKey ? recalledDraft(draft.draftKey) : undefined);
  const [current, set] = useState<Draft>(recalled?.draft ?? draft);
  const [prompt, setPrompt] = useState(recalled?.prompt ?? initial ?? "");
  const [stored, setStored] = useState<boolean | undefined>(recalled ? true : undefined);
  const [tab, setTab] = useState<Tab>("form");
  const [proposal, setProposal] = useState<{ spec: Blueprint; usage: Usage; base:SuggestionBase; sent:Definition }>();
  const [changes, setChanges] = useState<Blueprint[]>([]);
  const request = useRequest();
  const design = useRequest();
  const impactTarget = useRef<HTMLDivElement>(null);
  const { binding, spec } = current;
  const prior = state.apps.find(a => a.id === current.id);
  const conflict = !!current.id && (!prior || prior.archived || current.revision!==prior.revision);
  const suggestionChanged = !!proposal && !sameRequest(proposal.base,{spec,binding,prompt});
  function persist(next: Draft, text = prompt) {
    set(next);
    setStored(rememberDraft(next,text));
    request.setError("");
  }
  function change(spec: Blueprint) {
    setChanges(prev => [...prev.slice(-29), current.spec]);
    persist({ ...current, spec });
  }
  const update = (v: Partial<Binding>) => persist({ ...current, binding: { ...binding, ...v } });
  function save(copy = false) {
    void request.execute(async signal => {
      const payload = { id: copy ? undefined : current.id, revision: copy ? undefined : current.revision,
        spec: clean(spec), binding: parseBinding(relevantRoles(spec,binding),spec), requestKey: current.draftKey };
      return post<StudioApp>("app.save", payload, signal);
    }, app => {
      if (current.draftKey) forgetDraft(current.draftKey);
      toast(c("已保存", "Saved") + " · " + app.spec.title + " v" + app.revision);
      if (returnToDraft) back();
      else go({ view: "app", id: app.id }, true);
    });
  }
  const needsSources = uses(spec,"search") && !binding.sources.length;
  const chooseProject = needsProject(spec) && !binding.project;
  let issue = "";
  let checked:Definition|undefined;
  try {
    const parsed=clean(spec);
    checked={spec:parsed,binding:parseBinding(relevantRoles(parsed,binding),parsed)};
  } catch (error) { issue = localError(error,c); }
  const impact=prior && !conflict ? savingImpact(prior,checked,state.rules) : undefined;
  return <div className={s.stack} inert={request.busy || undefined} aria-busy={request.busy}>
    <div className={b.head}>
      <Title title={prior ? c("编辑应用", "Edit app") : c("应用草稿", "App draft")}
        subtitle={impact ? <ImpactShortcut value={impact} target={impactTarget} /> :
          stored ? c("草稿暂存在当前窗口", "Draft kept in this window") : c("保存后手动运行，可另行设置自动执行。", "Save for manual use. Triggers are configured separately.")}
        actions={<>
          {changes.length > 0 && <Button small variant="plain" icon="history" onClick={() => {
            persist({ ...current, spec: changes[changes.length-1] });
            setChanges(prev => prev.slice(0,-1));
          }}>{c("撤回编辑", "Undo")}</Button>}
          <Button variant="plain" disabled={request.busy} onClick={back}>{c("稍后再说", "Later")}</Button>
          {current.id && <Button onClick={() => save(true)} disabled={request.busy}>{c("另存为", "Save as new")}</Button>}
          <Button variant="primary" icon="save" disabled={request.busy || conflict} onClick={() => save()} data-save-app="">
            {request.busy ? c("保存中…", "Saving…") : c("保存应用", "Save app")}
          </Button>
        </>} />
      <Problem error={request.error} />
    </div>
    {conflict && <Notice warning>{c("当前应用已更新、归档或移除。可以将手头的草稿另存为新应用。", "The app changed, was archived or removed. Save your draft as a new app to keep it.")}</Notice>}
    {prior && <BeforeSave app={prior} checked={checked} blocked={conflict} value={impact} target={impactTarget}/>}
    {current.from === "import" && <Notice warning>{c("导入只包含表单和步骤，请逐项核对工具调用与默认值。原有权限和数据不会随文件导入。", "Review all steps and defaults in this imported draft. No permissions or history were imported.")}</Notice>}
    {current.from === "version" && <Notice>{current.restoredRevision && "v"+current.restoredRevision+" · "}{c("正在预览历史版本。保存会生成新版本，已有记录和任务保持不变。", "Reviewing an older version. Saving creates a new version and preserves tasks and entries.")}</Notice>}
    {stored === false && <Notice warning>{c("窗口存储不可用，离开前请先保存。", "Window storage is unavailable. Save before leaving.")}</Notice>}
    <details className={s.shade} open={initial ? true : undefined}>
      <summary>{c("用一句话修改应用", "Describe a change")}</summary>
      <div className={s.short}>
        <textarea rows={2} maxLength={14000} value={prompt} onChange={e => {
          setPrompt(e.target.value);
          persist(current, e.target.value);
        }} aria-label={c("修改要求", "Changes to make")} placeholder={c("例如，在保存前增加一次人工核对", "For example, ask for review before saving")} />
        <div className={s.row}>
          <span className={s.meta + " " + s.grow}>{c("向选定模型发送表单、默认值、步骤和修改要求。", "Sends fields, defaults, steps and your request to the selected model.")}</span>
          {!design.busy && <Button variant="plain" small icon="setting" onClick={()=>settings("models")}>{c("模型设置","Model settings")}</Button>}
          {design.busy ? <Button onClick={design.cancel}>{c("停止生成", "Stop")}</Button> :
            <Button icon="sparkles" disabled={!prompt.trim()} onClick={() => {
              setProposal(undefined);
              void design.execute(async signal => {
                const prior = clean(spec);
                const reply=await post<{ spec: Blueprint; usage: Usage }>("app.design", { request: prompt, prior, binding }, signal);
                return {...reply,base:{spec,binding,prompt},sent:{spec:prior,binding}};
              }, setProposal, false);
            }}>{c("生成修改建议", "Suggest changes")}</Button>}
        </div>
        <Problem error={design.error} />
        {proposal && <div className={s.box + " " + s.short}>
          <h3>{proposal.spec.title}</h3><p className={s.hint}>{proposal.spec.description}</p>
          <p>{proposal.spec.fields.map(f => f.name).join(" · ")}</p><StepsList spec={proposal.spec} expanded />
          <Differences before={proposal.sent} after={{spec:proposal.spec,binding:proposal.sent.binding}}
            left={c("提交的原稿","Submitted draft")} right={c("模型建议","Suggestion")} label={c("对比修改建议","Compare suggestion")}/>
          {suggestionChanged && <div role="status" data-old-suggestion="">
            <Notice warning>{c("草稿、连接或修改要求已变。为保留新编辑，当前建议仅供查看，请重新生成。",
              "The draft, connections or request changed. This suggestion is read-only. Generate a new one to apply changes.")}</Notice>
          </div>}
          {checkPlan(proposal.sent.spec)!==checkPlan(proposal.spec) && <Notice warning>{c(
            "建议改变了必做检查或所在步骤。应用后请核对命令和执行顺序。",
            "This suggestion changes required checks or their steps. Review the commands and order before saving.")}</Notice>}
          <Cost usage={proposal.usage} />
          <div className={s.row}>
            <Button onClick={() => setProposal(undefined)}>{c("保留原稿", "Keep original")}</Button>
            <Button variant="primary" disabled={suggestionChanged} onClick={() => {
              if (suggestionChanged) return;
              change(proposal.spec); setProposal(undefined); setTab("form");
            }}>{c("应用建议", "Apply suggestion")}</Button>
          </div>
        </div>}
      </div>
    </details>
    <div className={b.shell}>
      <div className={s.stack}>
        <div className={s.row}>
          <Switcher label={c("编辑区域", "Edit section")} value={tab} onChange={setTab} items={[
            ["form", c("表单", "Form")], ["steps", c("步骤", "Steps") + " · " + spec.steps.length],
            ["connect", c("连接与用量", "Connections")],
          ]} />
        </div>
        {(needsSources || chooseProject) && <Notice>
          {c("运行前还需", "Before running, ")}{[needsSources && c("选择资料", "select sources"), chooseProject && c("关联项目", "select a project")].filter(Boolean).join(" · ")}
          {tab !== "connect" && <Button small variant="plain" onClick={() => setTab("connect")}>{c("去设置", "Configure")}</Button>}
        </Notice>}
        {tab!=="connect" && readsRows(spec) && <Notice>
          <Summary spec={spec} value={binding.recent}/>
          <Button small variant="plain" onClick={()=>setTab("connect")}>{c("选择引用列","Choose columns")}</Button>
        </Notice>}
        {tab === "form" && <Basics spec={spec} change={change} />}
        {tab === "steps" && <StepsBuilder spec={spec} change={change} />}
        {tab === "connect" && <Connections spec={spec} binding={binding} update={update} />}
        {issue && <p className={s.hint}>{issue}</p>}
        {tab !== "connect" && <div className={s.row + " " + s.end}>
          <Button small icon="arrowright" onClick={() => setTab(tab === "form" ? "steps" : "connect")}>
            {tab === "form" ? c("检查步骤", "Review steps") : c("检查连接", "Review connections")}
          </Button>
        </div>}
      </div>
      <aside className={b.preview}><Preview spec={spec} binding={binding} /></aside>
    </div>
  </div>;
}
