"use client";
import { useMemo, useState } from "react";
import { templates } from "@/lib/studio/templates";
import { FromTable, ImportApp, Start } from "./Start";
import type { StudioApp } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { bindingFor, usePageState, useStudio } from "./state";
import { engine, money } from "./labels";
import { Button, Confirm, Empty, Glyph, Heading, SearchBox, Switcher, Title, s } from "./UI";
import { needsProject, uses } from "./Forms";
import { RunList } from "./Tasks";
import { HomeWork } from "./Inbox";
import { organizeWork } from "@/lib/studio/attention";
import { Agenda } from "./Agenda";
import { QuickApps } from "./QuickApps";
import { tokenCount } from "./Usage";
import { drafts, forgetDraft } from "./drafts";
import home from "./home.module.css";

function AppTiles({ apps }: { apps: StudioApp[] }) {
  const { c, go } = useStudio();
  return <div className={s.grid}>{apps.map(app => <button type="button" key={app.id} className={home.tile}
    onClick={() => go({ view: "app", id: app.id })}>
    <span className={s.row}><Glyph icon={app.spec.icon} />
      <strong className={s.grow + " " + s.cut}>{app.spec.title}</strong>
      {app.restoredAt && <span className={s.meta}>{c("副本","Copy")}</span>}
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
  const [scope,select] = usePageState<"all"|"local"|"model"|"project">("template-scope","all");
  const available = items.filter(spec => {
    if (count) return ["pen","calendar","list"].includes(spec.icon);
    const project = needsProject(spec) || uses(spec,"harmony");
    const model = uses(spec,"prompt") || uses(spec,"agent");
    return scope==="all" || (scope==="local" ? !model && !project : scope==="model" ? model : project);
  });
  return <section className={s.stack}>
    <Heading actions={count && <Button variant="plain" small onClick={() => go({ view: "new" })}>{c("全部模板", "All templates")} <AliIcon name="chevron-right" size={13} /></Button>}>
      {c("从模板开始", "Start with a template")}
    </Heading>
    {!count && <div className={s.row}><Switcher value={scope} onChange={select} label={c("模板类型","Template type")}
      items={[["all",c("不限","All")],["local",c("本地即可","Local only")],["model",c("使用模型","Model")],["project",c("项目与设备","Projects & devices")]]}/>
    </div>}
    <div className={s.grid}>{available.slice(0, count).map(spec => <button type="button" key={spec.title} className={home.tile} data-template={spec.icon}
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
  const { c, state, go, lang, sessions } = useStudio();
  const apps = state.apps.filter(a => !a.archived);
  const active = organizeWork(sessions,state.open);
  const closed = state.runs.filter(r=>r.state==="completed" || r.state==="cancelled");
  const recent = state.runs.map(r => r.appId);
  const preferred = [...apps].sort((a,b) => Number(b.pinned) - Number(a.pinned) ||
    (recent.indexOf(a.id) + 1 || Infinity) - (recent.indexOf(b.id) + 1 || Infinity)).slice(0,6);
  const day = state.today;
  const metrics = [
    [c("今日完成", "Completed today"), String(day.completed)], [c("待处理", "Needs review"), String(day.attention+active.additional)],
    [c("今日用量", "Tokens today"), tokenCount(day,lang)], [c("已知费用估算", "Known estimates"), money(day.estimated)],
  ];
  return <div className={s.section}>
    <div className={s.stack}>
      <div className={home.welcome} data-actions={state.apps.length ? "yes":undefined}>
        <div className={s.short}>
          <span className={home.date}>{new Date(day.date).toLocaleDateString(lang, { timeZone:"UTC", month: "long", day: "numeric", weekday: "long" })}</span>
          <h1>{apps.length ? c("今天的工作", "Today’s work") : c("把常做的事变成应用", "Turn repeat work into an app")}</h1>
          <p className={s.hint}>{apps.length ? c("打开应用开始工作，或查看正在等你处理的任务。", "Open an app or pick up a task that needs you.") :
            c("写下应用名和列名，或请 AI 设计。下次只需填写有变化的内容。", "List the columns you need or ask AI to design an app. Next time, fill in just what changed.")}</p>
        </div>
        {state.apps.length ? <div className={s.row}>
          <Button icon="calendar" onClick={()=>go({view:"recap"})}>{c("工作小结","Work recap")}</Button>
          {!!apps.length && <Button variant="primary" icon="plus" onClick={() => go({ view: "new" })}>{c("新建应用", "New app")}</Button>}
        </div> : <DeskSketch />}
      </div>
      {!apps.length && <Start />}
      <DraftLink />
    </div>
    <HomeWork work={active} />
    {apps.some(app=>!!app.agenda) && <Agenda />}
    {!!apps.length && <section className={s.stack}>
      <Heading actions={<Button variant="plain" small onClick={() => go({ view: "apps" })}>{c("全部应用", "All apps")} <AliIcon name="chevron-right" size={13} /></Button>}>
        {c("常用应用", "Quick access")}
      </Heading>
      <QuickApps apps={preferred} />
    </section>}
    {(day.count > 0 || day.hasUsage) && <section className={s.short}>
      <Heading actions={<Button variant="plain" small onClick={()=>go({view:"usage"})}>
        {c("用量明细","Usage details")} <AliIcon name="chevron-right" size={13}/></Button>}>
        {c("工作室用量", "Studio activity")}
      </Heading>
      <div className={home.meters}>{metrics.map(([name, val]) => <div key={name}>
        <div className={s.meta}>{name}</div><strong>{val}</strong>
      </div>)}</div>
      <p className={s.meta}>{c("包含今天的应用设计、整理记录、资料问答和任务执行。只累加模型报告的用量和已知费用。","Includes today’s app design, extraction, library Q&A and tasks. Only reported usage and known prices are counted.")}</p>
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
      {state.desktop && <Button icon="archive" onClick={() => go({ view:"transfer" })}>{c("加密备份","Encrypted backup")}</Button>}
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
      <Title title={c("新建应用", "New app")} subtitle={c("本地建表、使用 AI 设计，或选用下方模板。草稿随时可改。", "Build a table, design with AI or use a template below. Edit your draft before saving.")} />
      <Start initial={initial} />
    </div>
    <Templates />
  </div>;
}
