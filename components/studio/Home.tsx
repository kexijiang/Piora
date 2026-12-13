"use client";
import { UseTables } from "./CollectTable";
import { ContinueWith } from "./Handoff";
import { useMemo, useRef, useState } from "react";
import { fromConversation, templates } from "@/lib/studio/templates";
import { parsePortable } from "@/lib/studio/validation";
import type { Blueprint, ContextSeed, StudioApp, Usage } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { post } from "./client";
import { bindingFor, usePageState, useRequest, useStudio, type Draft } from "./state";
import { engine, localError, money } from "./labels";
import { Button, Confirm, Empty, Glyph, Heading, Notice, Problem, SearchBox, Switcher, Title, s } from "./UI";
import { needsProject } from "./Forms";
import { ActiveSessions, RunList } from "./Tasks";
import { Agenda } from "./Agenda";
import { tokenCount } from "./Usage";
import { drafts, forgetDraft } from "./drafts";
import home from "./home.module.css";

function AppTiles({ apps }: { apps: StudioApp[] }) {
  const { c, go } = useStudio();
  return <div className={s.grid}>{apps.map(app => <button type="button" key={app.id} className={home.tile}
    onClick={() => go({ view: "app", id: app.id })}>
    <span className={s.row}><Glyph icon={app.spec.icon} />
      <strong className={s.grow + " " + s.cut}>{app.spec.title}</strong>
      {app.pinned && <AliIcon name="pushpin" size={14} style={{ color: "var(--studio-blue)" }} />}
    </span>
    <span className={s.hint + " " + s.clamp}>{app.spec.description || app.spec.steps.map(item => item.title).join(" · ")}</span>
    <span className={s.row + " " + s.meta}>
      <span className={s.grow}>{engine(app.spec, c)} · {app.spec.steps.length}{c(" 步", " steps")}</span>
      <AliIcon name="arrowright" size={14} />
    </span>
  </button>)}</div>;
}
function Templates({ count }: { count?: number }) {
  const { c, lang, go, project } = useStudio();
  const items = useMemo(() => templates(lang), [lang]);
  return <section className={s.stack}>
    <Heading actions={count && <Button variant="plain" small onClick={() => go({ view: "new" })}>{c("全部模板", "All templates")} <AliIcon name="chevron-right" size={13} /></Button>}>
      {c("从模板开始", "Start with a template")}
    </Heading>
    <div className={s.grid}>{items.slice(0, count).map(spec => <button type="button" key={spec.title} className={home.tile} data-template={spec.icon}
      onClick={() => go({ view: "editor", draft: { spec, binding: bindingFor(lang, needsProject(spec) ? project : undefined), from: "template" } })}>
      <span className={s.row}>
        <Glyph icon={spec.icon} />
        <strong className={s.grow}>{spec.title}</strong>
        <span className={s.meta}>{engine(spec, c)}</span>
      </span>
      <span className={s.hint}>{spec.description}</span>
    </button>)}</div>
  </section>;
}

function DraftLink() {
  const { c, go } = useStudio();
  const [items, set] = useState(drafts);
  return <>{items.map(saved => <div key={saved.draft.draftKey} className={s.row + " " + s.shade}>
    <span className={s.grow}>{c("未保存的草稿", "Unsaved draft")} · {saved.draft.spec.title || c("未命名", "Untitled")}</span>
    <Button small icon="pencil" onClick={() => go({ view: "editor", ...saved })}>{c("继续编辑", "Continue editing")}</Button>
    <Confirm small variant="plain" prompt={c("放弃这份草稿？", "Discard this draft?")} onConfirm={() => { forgetDraft(saved.draft.draftKey!); set(drafts()); }}>
      {c("放弃", "Discard")}
    </Confirm>
  </div>)}</>;
}

function FromTable() {
  const { c, go } = useStudio();
  return <Button small variant="plain" icon="database" onClick={()=>go({view:"table"})}>{c("从表格创建","From a table")}</Button>;
}
function ImportApp() {
  const { c, go, lang } = useStudio();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  return <>
    <input ref={file} type="file" accept=".json,application/json" aria-label={c("应用文件", "App file")} style={{ display: "none" }}
      onChange={async event => {
        const item = event.target.files?.[0];
        event.target.value = "";
        if (!item) return;
        try {
          if (item.size > 512 * 1024) throw new Error(c("应用文件过大", "The app file is too large"));
          const spec = parsePortable(JSON.parse(await item.text()));
          go({ view: "editor", draft: { spec, binding: bindingFor(lang), from: "import" } });
        } catch (err) { setError(err instanceof SyntaxError ? c("请选择 JSON 应用文件。", "Choose a JSON app file.") : localError(err, c)); }
      }} />
    <Button variant="plain" small icon="import" onClick={() => { setError(""); file.current?.click(); }}>{c("导入应用", "Import")}</Button>
    <Problem error={error} />
  </>;
}
function Start({ initial }: { initial?: string }) {
  const { c, go, lang, settings, toast } = useStudio();
  const [value, setValue] = useState(initial || "");
  const { execute, error, busy, cancel } = useRequest();
  const binding = bindingFor(lang);
  function blank() {
    const spec: Blueprint = {
      title: "", description: "", icon: "list",
      fields: [{ name: c("内容", "Content"), kind: "multiline", required: true }],
      steps: [{ kind: "record", title: c("保存记录", "Save entry"), text: "" }],
    };
    go({ view: "editor", draft: { spec, binding }, prompt: value });
  }
  function submit() {
    if (!value.trim() || busy) return;
    void execute(signal => post<{ spec: Blueprint; usage: Usage }>("app.design", { request: value, binding }, signal),
      ({ spec, usage }) => {
        toast(c("已生成草稿", "Draft ready") + " · " + usage.model);
        go({ view: "editor", draft: { spec, binding, from: "model" } });
      }, false);
  }
  return <div className={s.short}>
    <div className={home.compose}>
      <textarea rows={2} aria-label={c("描述要做的应用", "Describe your app")} readOnly={busy}
        placeholder={c("比如，帮我做一个写作进度表，每次填章节和字数，自动计算稿费。", "For example, track each chapter, word count and estimated writing fee.")}
        value={value} maxLength={14000} onChange={e => setValue(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }} />
      <div className={s.row}>
        <Button small variant="plain" icon="plus" onClick={blank} disabled={busy}>{c("空白应用", "Blank app")}</Button>
        <FromTable />
        <ImportApp />
        <span className={s.grow} />
        {busy ? <Button icon="stop" onClick={cancel}>{c("停止生成", "Stop")}</Button> :
          <Button variant="primary" icon="sparkles" disabled={!value.trim()} onClick={submit} title={c("使用默认模型生成草稿", "Generate with the default model")}>
            {c("生成草稿", "Generate draft")}
          </Button>}
      </div>
    </div>
    {!busy && !error && <div className={s.row}>
      <span className={s.meta+" "+s.grow}>{c("生成草稿时，描述会发送给默认模型。从表格、模板或空白应用开始无需模型。","Drafting sends your description to the default model. Tables, templates and blank apps can be created locally.")}</span>
      <Button small variant="plain" onClick={() => settings("models")}>{c("模型设置", "Model settings")}</Button>
    </div>}
    {busy && <span className={s.hint} role="status">{c("正在设计参数和步骤…", "Designing inputs and steps…")}</span>}
    {error && <div className={s.row}>
      <Problem error={error} />
      <Button small variant="plain" onClick={() => settings("models")}>{c("模型设置", "Model settings")}</Button>
    </div>}
  </div>;
}

function DeskSketch() {
  return <svg viewBox="0 0 220 112" className={home.sketch} aria-hidden="true">
    <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
      <path d="M8 94H212M27 100H71M155 101H175" stroke="var(--border-strong)" />
      <path d="M0 68c16 0 12-17 32-17h24m93 21h30c17 0 8-29 29-29" stroke="var(--text-dim)" strokeDasharray="2 5" />
      <g transform="rotate(-12 88 57)" stroke="currentColor">
        <rect x="45" y="23" width="83" height="64" rx="7" fill="var(--bg-panel)" />
        <path d="M45 37h83M57 30h2m4 0h2" />
      </g>
      <g transform="rotate(7 134 51)" stroke="currentColor">
        <rect x="85" y="15" width="94" height="70" rx="8" fill="var(--bg)" />
        <path d="M85 30h94M94 22h1m4 0h1m4 0h1" />
        <path d="M115 44h46m-46 7h30m-30 12h36m-36 7h22" opacity=".4" />
        <path d="m96 46 4 4 7-9m-11 24 4 4 7-9" stroke="var(--studio-good)" strokeWidth="2.3"/>
      </g>
      <g transform="rotate(-6 57 72)">
        <rect x="27" y="53" width="53" height="37" rx="6" fill="var(--bg)" stroke="var(--studio-good)" />
        <path d="M37 79V69m8 10V61m8 18V72m8 7V66m8 13V59" strokeWidth="4" stroke="var(--studio-good)" />
      </g>
      <circle cx="170" cy="79" r="15" stroke="var(--studio-good)" fill="var(--studio-good)" />
      <path d="m165 79 4 4 7-9" stroke="var(--bg)" strokeWidth="2.2"/>
      <path d="M44 12v8m-4-4h8m144-4v9m-4-5h8m-4 36v6m-3-3h6" stroke="var(--studio-good)" />
    </g>
  </svg>;
}

export function Today() {
  const { c, state, go, lang } = useStudio();
  const apps = state.apps.filter(a => !a.archived);
  const active = state.open;
  const closed = state.runs.filter(r=>r.state==="completed" || r.state==="cancelled");
  const recent = state.runs.map(r => r.appId);
  const preferred = [...apps].sort((a,b) => Number(b.pinned) - Number(a.pinned) ||
    (recent.indexOf(a.id) + 1 || Infinity) - (recent.indexOf(b.id) + 1 || Infinity)).slice(0,6);
  const day = state.today;
  const metrics = [
    [c("今日完成", "Completed today"), String(day.completed)], [c("待处理", "Needs review"), String(day.attention)],
    [c("今日用量", "Tokens today"), tokenCount(day,lang)], [c("已知费用估算", "Known estimates"), money(day.estimated)],
  ];
  return <div className={s.section}>
    <div className={s.stack}>
      <div className={home.welcome}>
        <div className={s.short}>
          <span className={home.date}>{new Date(day.date).toLocaleDateString(lang, { timeZone:"UTC", month: "long", day: "numeric", weekday: "long" })}</span>
          <h1>{apps.length ? c("今天的工作", "Today’s work") : c("把常做的事变成应用", "Turn repeat work into an app")}</h1>
          <p className={s.hint}>{apps.length ? c("打开应用开始工作，或查看正在等你处理的任务。", "Open an app or pick up a task that needs you.") :
            c("描述一次工作，或从模板开始。以后只需填写变化的内容。", "Describe a task or choose a template. Next time, fill in just what changed.")}</p>
        </div>
        {apps.length ? <Button variant="primary" icon="plus" onClick={() => go({ view: "new" })}>{c("新建应用", "New app")}</Button> : <DeskSketch />}
      </div>
      {!apps.length && <Start />}
      <DraftLink />
    </div>
    <ActiveSessions compact />
    {!!active.length && <section className={s.short}>
      <Heading actions={<Button variant="plain" small onClick={() => go({ view: "tasks" })}>{c("全部任务", "All tasks")} <AliIcon name="chevron-right" size={13} /></Button>}>
        {c("进行中与待处理", "Active and waiting")}
      </Heading>
      <RunList list={active.slice(0, 4)} />
    </section>}
    {apps.some(app=>!!app.agenda) && <Agenda />}
    {!!apps.length && <section className={s.stack}>
      <Heading actions={<Button variant="plain" small onClick={() => go({ view: "apps" })}>{c("全部应用", "All apps")} <AliIcon name="chevron-right" size={13} /></Button>}>
        {c("常用应用", "Quick access")}
      </Heading>
      <AppTiles apps={preferred} />
    </section>}
    {(day.count > 0 || day.hasUsage) && <section className={s.short}>
      <Heading actions={<Button variant="plain" small onClick={()=>go({view:"usage"})}>
        {c("用量明细","Usage details")} <AliIcon name="chevron-right" size={13}/></Button>}>
        {c("工作室用量", "Studio activity")}
      </Heading>
      <div className={home.meters}>{metrics.map(([name, val]) => <div key={name}>
        <div className={s.meta}>{name}</div><strong>{val}</strong>
      </div>)}</div>
      <p className={s.meta}>{c("包含今天的应用设计、资料问答和任务执行。只累加模型报告的用量和已知费用。","Includes today’s app design, library Q&A and tasks. Only reported usage and known prices are counted.")}</p>
    </section>}
    {!apps.length && <Templates count={3} />}
    {!!apps.length && !!closed.length && <section className={s.short}>
      <Heading>{c("最近任务", "Recent tasks")}</Heading>
      <RunList list={closed.slice(0, 5)} />
    </section>}
    {!apps.length && <div className={home.fromChat}>
      <span><AliIcon name="chat-bubble" size={18} /></span>
      <div><strong>{c("已经在对话里做过一次？", "Already did this in chat?")}</strong>
        <div className={s.hint}>{c("在一条回复下点「保存到工作室」，把问答变成应用或存入资料库。", "Choose Save to Studio below an answer to create an app or keep the exchange in your library.")}</div></div>
    </div>}
  </div>;
}

export function Catalog() {
  const { c, state, go } = useStudio();
  const [text, setText] = usePageState("app-query","");
  const [filter, setFilter] = usePageState<"all" | "pin" | "archive">("app-filter","all");
  const list = state.apps.filter(a => (filter === "archive" ? a.archived : !a.archived && (filter !== "pin" || a.pinned)) &&
    (a.spec.title + " " + a.spec.description).toLocaleLowerCase().includes(text.trim().toLocaleLowerCase()));
  return <div className={s.section}>
    <Title title={c("我的应用", "My apps")} actions={<>
      <FromTable /><ImportApp /><Button variant="primary" icon="plus" onClick={() => go({ view: "new" })}>{c("新建应用", "New app")}</Button>
    </>} />
    <DraftLink />
    <div className={s.stack}>
      <div className={s.row}>
        <Switcher label={c("应用范围", "App filter")} items={[["all",c("全部","All")],["pin",c("已固定","Pinned")],["archive",c("已归档","Archived")]]}
          value={filter} onChange={setFilter} />
        <span className={s.grow} />
        <SearchBox value={text} onChange={setText} placeholder={c("搜索应用", "Find an app")} />
      </div>
      {list.length ? <AppTiles apps={list} /> : state.apps.length || text || filter !== "all" ?
        <Empty icon="search" title={c("这里还没有应用", "No matching apps")} /> : null}
    </div>
    {!state.apps.length && filter === "all" && !text && <Templates />}
  </div>;
}

export function Create({ initial }: { initial?: string }) {
  const { c } = useStudio();
  return <div className={s.section}>
    <div className={s.stack}>
      <Title title={c("新建应用", "New app")} subtitle={c("使用默认模型生成可编辑的草稿，或直接选用下方模板。", "Generate an editable draft using the default model, or start from a template.")} />
      <Start initial={initial} />
    </div>
    <Templates />
  </div>;
}

export function Capture({ seed }: { seed: ContextSeed }) {
  const { c, go, lang, toast, openSession } = useStudio();
  const [text, setText] = usePageState("question",seed.text.slice(0, 12000));
  const [reply, setReply] = usePageState("reply",(seed.reply ?? "").slice(0, 12000));
  const [title, setTitle] = usePageState("name",(seed.text || seed.reply || "").trim().split(/\r?\n/)[0].slice(0, 48));
  const { execute, busy, cancel, error } = useRequest();
  const request = JSON.stringify({ title, question: text, example: reply });
  const binding = bindingFor(lang, undefined, seed.sessionId);
  const clipped = seed.text.length > 12000 || (seed.reply?.length ?? 0) > 12000;
  const current = { ...seed, title, text, reply };
  const editor = (spec: Blueprint) => go({ view: "editor", draft: { spec: { ...spec, title: title.trim() || spec.title }, binding, from: "chat" } });
  return <div className={s.stack}>
    <Title title={c("保存到工作室", "Save to Studio")} subtitle={c("先删去私密内容，再选择这次问答的用途。", "Remove sensitive details and choose what to keep.")}
      actions={seed.sessionId && <Button small variant="plain" icon="chat-bubble" onClick={() => openSession(seed.sessionId!)}>{c("原会话", "Original chat")}</Button>} />
    {clipped && <Notice warning>{c("长消息只取前 12,000 字，可自行调整。", "Long messages have been trimmed to 12,000 characters each.")}</Notice>}
    <label className={s.field}><span>{c("名称", "Name")}</span><input value={title} maxLength={80} onChange={e => setTitle(e.target.value)} /></label>
    <label className={s.field}><span>{c("你的提问", "Your question")}</span><textarea aria-label={c("你的提问", "Your question")} rows={3} value={text} maxLength={12000} onChange={e => setText(e.target.value)} /></label>
    <label className={s.field}><span>{c("回复示例", "Answer example")}</span><textarea aria-label={c("回复示例", "Answer example")} rows={6} value={reply} maxLength={12000} onChange={e => setReply(e.target.value)} /></label>
    <div className={s.hint}>{c("模型提取会发送上面的文本。手动创建只使用名称和提问，不调用模型。", "Extraction sends the text above to your model. Manual creation uses just the name and question locally.")}</div>
    {request.length > 14000 && <Notice warning>{c("模型提取最多 14,000 字，请精简上方内容。", "Shorten the text to 14,000 characters to use extraction.")}</Notice>}
    <Problem error={error} />
    <div className={s.row}>
      <Button icon="database" disabled={busy || !(text || reply)} onClick={() => go({ view: "add-source", seed: current })}>{c("存入资料库", "Save to library")}</Button>
      {!busy && <UseTables text={reply} title={title || c("对话回复","Chat reply")} clipped={clipped} />}
      {!busy && <ContinueWith title={title || c("对话回复","Chat reply")} text={reply} label={c("用回复填表","Use reply in an app")} />}
      <span className={s.grow} />
      <Button disabled={busy} onClick={() => editor(fromConversation(current, lang))}>{c("手动创建", "Create manually")}</Button>
      {busy ? <Button onClick={cancel}>{c("停止提取", "Stop")}</Button> :
        <Button variant="primary" icon="sparkles" disabled={request.length > 14000 || !(text.trim() || reply.trim())} onClick={() =>
          void execute(signal => post<Pick<Draft,"spec"> & { usage: Usage }>("app.design", { request, binding }, signal), result => {
            toast(c("已提取应用草稿", "Draft extracted") + " · " + result.usage.model);
            editor(result.spec);
          }, false)}>{c("提取为应用", "Extract app")}</Button>}
    </div>
  </div>;
}
