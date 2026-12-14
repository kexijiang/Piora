"use client";

import { useState } from "react";
import type { AppVersion, Run, StudioApp, Values } from "@/lib/studio/types";
import { portable } from "@/lib/studio/validation";
import { post } from "./client";
import { useLaunchInputs } from "./launch-inputs";
import { freshValues, useDownload, usePageState, useRequest, useStudio, useView, type Page } from "./state";
import { engine, stamp } from "./labels";
import { Button, Choice, Confirm, Empty, Heading, Loading, Notice, Problem, Switcher, Title, s } from "./UI";
import { ExecutionInfo, InputFields, needsProject, uses } from "./Forms";
import { Differences } from "./versions/Differences";
import { Inspect } from "./recent/Inspect";
import { TrialButton } from "./rehearsal/TrialButton";
import { Insights } from "./Insights";
import { Entries } from "./Entries";
import { History } from "./Tasks";
import { RemoveApp } from "./Removal";

type AppScreen = Extract<Page, { view: "app" }>;

function Launch({ app, inputs, incoming }: { app: StudioApp; inputs?: Values; incoming?: AppScreen["prefill"] }) {
  const { c, state, go, openSession } = useStudio();
  const { values, change, pending, prepare, delivered, prefill, conflict, detach, dismiss } = useLaunchInputs(app,inputs,incoming);
  const [allow, setAllow] = useState(false);
  const { execute, error, busy } = useRequest();
  const tools = uses(app.spec, "agent");
  const needProject = needsProject(app.spec) && !app.binding.project;
  const missing = uses(app.spec,"search") && (!app.binding.sources.length || app.binding.sources.some(id => !state.sources.some(s => s.id === id)));
  const device = uses(app.spec, "harmony") && !state.desktop;
  const stale = !!prefill && prefill.appRevision !== app.revision;
  const blocked = needProject || missing || device || stale || conflict;
  function submit() {
    if (busy || blocked || (tools && !allow)) return;
    const id = prepare();
    const handoff = prefill?.source && { ...prefill.source, field: prefill.field };
    void execute(signal => post<Run>("run.start", { appId: app.id, revision: app.revision, inputs: values, key: id, allowTools: allow, handoff },signal),
      run => {
        delivered(id);
        go({ view: "run", id: run.id });
      });
  }
  return <div className={s.split}>
    <form className={s.box + " " + s.stack} onSubmit={e => { e.preventDefault(); submit(); }}>
      <Heading>{c("本次输入", "Inputs")}</Heading>
      {prefill && !stale && <Notice>
        <div>{c("已填入","Filled")}「{prefill.field}」 · {c("来自 ","From ")}{prefill.title}</div>
        {prefill.source && <div className={s.row}>
          <span>{c("运行后两次任务将互相关联。","Running links both tasks.")}</span>
          <Button small variant="plain" onClick={detach} disabled={pending || busy}>{c("取消关联","Unlink")}</Button>
        </div>}
      </Notice>}
      <fieldset disabled={busy} style={{ border: "none", minWidth: 0, margin: 0, padding: 0 }}>
        <InputFields spec={app.spec} values={values} change={change} />
      </fieldset>
      {blocked && <Notice warning>
        {stale && <div>{c("应用版本已更新，请返回上一步重新选择参数。","This app changed. Go back and select an input again.")}</div>}
        {conflict && <>
          <p>{c("上次提交尚未收到回执，请先核对，避免重复运行。","A previous submission has no receipt. Check it before you run again.")}</p>
          <div className={s.row}>
            <Button small onClick={() => go({view:"app",id:app.id})}>{c("查看上次提交","Review last submission")}</Button>
            <Confirm small prompt={c("已核对任务历史，放弃找回上次提交？","Checked your task history and ready to discard recovery?")} onConfirm={dismiss}>{c("已核对","Checked")}</Confirm>
          </div>
        </>}
        {needProject && <div>{c("请先编辑应用，选择要操作的项目。", "Edit this app and choose a project first.")}</div>}
        {missing && <div>{c("请在编辑器的「连接与用量」中选择资料。", "Select sources under Connections in the editor.")}</div>}
        {device && <div>{c("请在桌面端核验设备记录。", "Open the desktop app to verify device records.")}</div>}
        {(needProject || missing) && <Button small icon="edit" onClick={() => go({ view: "editor", draft: app })}>{c("编辑应用", "Edit app")}</Button>}
      </Notice>}
      {tools && <Choice checked={allow} onChange={setAllow}>{c("我已核对步骤，允许本次开启智能体会话并按现有权限使用工具。", "I have reviewed the steps and allow this run to start an agent with current tool permissions.")}</Choice>}
      {pending && !busy && <Notice>{c("尚未收到提交回执。保持输入不变再次提交，将查找同一次任务。", "No receipt yet. Submitting unchanged inputs will recover the same task.")}</Notice>}
      <Problem error={error} />
      <div className={s.row}>
        <Button disabled={busy} variant="plain" onClick={() => change(freshValues(app.spec))}>{c("重置", "Reset")}</Button>
        <span className={s.grow} />
        <Button type="submit" variant="primary" icon="play" disabled={busy || blocked || (tools && !allow)} data-run-app="">
          {busy ? c("正在提交…","Starting…") : c("运行应用", "Run app")}
        </Button>
      </div>
    </form>
    <aside className={s.stack}>
      <Heading actions={<TrialButton spec={app.spec} binding={app.binding} values={values}/>}>
        {c("将执行的步骤", "What will run")}
      </Heading>
      <ExecutionInfo spec={app.spec} binding={app.binding} values={values} expanded={tools} />
      {app.binding.recent && <Inspect app={app} key={app.id+"-"+app.revision}/> }
      <div className={s.row}>
        {app.binding.sourceSession && <Button small icon="chat-bubble" onClick={() => openSession(app.binding.sourceSession!)}>{c("查看原会话", "Original chat")}</Button>}
        <Button small icon="zap" onClick={() => go({ view: "rule", appId: app.id })}>{c("设置自动执行", "Add trigger")}</Button>
      </div>
    </aside>
  </div>;
}

function Versions({ app }: { app: StudioApp }) {
  const { c, go, lang } = useStudio();
  const [before, setBefore] = useState<number>();
  const { data, error, refresh } = useView<AppVersion[]>("versions", { id: app.id, before });
  return <div className={s.stack}>
    <Notice>{c("每次保存都会留下一个版本。恢复时先预览草稿，保存后生成新版本。", "Each save creates a version. Restore into a draft and save to create a new version.")}</Notice>
    <Problem error={error} retry={refresh} />
    {data?.map(version => <div key={version.revision} data-saved-version={version.revision} className={s.box + " " + s.short}>
      <div className={s.row}>
        <h3 className={s.grow}>v{version.revision} · {version.spec.title}</h3>
        <span className={s.meta}>{stamp(version.updated,lang,true)}</span>
        {version.revision === app.revision ? <span className={s.meta}>{c("当前版本", "Current")}</span> :
          <Button small icon="history" disabled={app.archived} onClick={() => go({ view: "editor",
            draft: { ...version, revision: app.revision, restoredRevision:version.revision, from: "version" } })}>{c("恢复为草稿", "Restore as draft")}</Button>}
      </div>
      {version.revision!==app.revision && <Differences before={app} after={version}
        label={c("对照当前版本", "Compare with current")}
        left={c("当前 ","Current ")+"v"+app.revision} right={c("历史 ","Earlier ")+"v"+version.revision}/>}
      <details><summary>{version.spec.fields.length}{c(" 个参数", " inputs")} · {version.spec.steps.length}{c(" 个步骤", " steps")}</summary>
        <p className={s.hint}>{version.spec.fields.map(f => f.name).join(" · ")}</p>
        <ExecutionInfo spec={version.spec} binding={version.binding} expanded />
      </details>
    </div>)}
    {!data && !error && <Loading />}
    <div className={s.row}>
      {before && <Button small onClick={() => setBefore(undefined)}>{c("最新版本", "Latest")}</Button>}
      {data && data.length === 20 && data.at(-1)!.revision > 1 && <Button small onClick={() => setBefore(data.at(-1)!.revision)}>{c("更早版本", "Older versions")}</Button>}
    </div>
  </div>;
}
export function AppPage({ page }: { page: AppScreen }) {
  const { c, state, go, toast, refresh } = useStudio();
  const download = useDownload();
  const [selected, select] = usePageState<NonNullable<AppScreen["tab"]>>("app-tab",page.tab ?? "use");
  const [exporting, setExporting] = useState(false);
  const app = state.apps.find(a => a.id === page.id);
  const request = useRequest();
  if (!app) return <Empty icon="sync" title={c("正在同步应用", "Syncing app")} action={<Button small onClick={refresh}>{c("刷新", "Refresh")}</Button>} />;
  const tab = app.archived && selected === "use" ? "entries" : selected;
  const toggle = (flag: "pinned" | "archived") => void request.execute(signal => post<StudioApp>("app.flag",
    { flag, id: app.id, revision: app.revision, value: !app[flag] }, signal),
    updated => {
      if (flag === "archived") {
        toast(updated.archived ? c("应用已归档", "App archived") : c("应用已恢复", "App restored"));
        select(updated.archived ? "entries" : "use");
      }
    });
  return <div className={s.section}>
    <Title icon={app.spec.icon} title={app.spec.title} subtitle={"v" + app.revision + " · " + engine(app.spec,c) + (app.spec.description ? " · " + app.spec.description : "")}
      actions={<>
        {!app.archived ? <>
          <Button small variant={app.pinned ? "soft" : "plain"} icon="pushpin" disabled={request.busy} onClick={() => toggle("pinned")}>
            {app.pinned ? c("取消固定", "Unpin") : c("固定", "Pin")}
          </Button>
          <Button small icon="edit" onClick={() => go({ view: "editor", draft: app })}>{c("编辑应用", "Edit app")}</Button>
        </> : <Button small icon="history" disabled={request.busy} onClick={() => toggle("archived")}>{c("恢复应用", "Restore app")}</Button>}
        <Button small icon="export" aria-expanded={exporting} onClick={() => setExporting(!exporting)}>{c("导出应用", "Export app")}</Button>
      </>} />
    <Problem error={request.error} />
    {app.restoredAt && <div className={s.hint}>
      {c("备份副本","Backup copy")} · {new Date(app.restoredAt).toLocaleString()}
      {app.archived && c(" · 目前已归档。启用后请核对项目、资料和模型。"," · Archived. Review projects, sources and models after restoring.")}
    </div>}
    {exporting && <div className={s.shade + " " + s.short}>
      <p className={s.hint}>{c("文件包含表单默认值和步骤文字，分享前请检查敏感信息。项目路径、授权、资料、历史记录和自动规则不随应用导出。", "The file includes defaults and step text. Review for sensitive content before sharing. It excludes project bindings, permissions, sources, history and triggers.")}</p>
      <div className={s.row}><Button small icon="download" onClick={() => {
        download(app.spec.title + ".piora.json", portable(app.spec), "application/json"); setExporting(false);
      }}>{c("下载应用文件", "Download app file")}</Button></div>
    </div>}
    <div className={s.row}>
      <Switcher label={c("应用视图", "App view")} value={tab} onChange={select} items={[
        ...(!app.archived ? [[ "use", c("运行", "Run") ] as const] : []),
        ["entries",c("记录", "Entries")], ["insight",c("统计","Insights")], ["history",c("任务历史", "History")], ["versions",c("版本", "Versions")],
      ]} />
      <span className={s.grow} />
      {!app.archived && <Confirm small variant="plain" icon="archive" disabled={request.busy} onConfirm={() => toggle("archived")}
        prompt={c("归档会暂停关联规则，保留数据与进行中的任务。确定归档？", "Archive and pause triggers? Entries and active runs are kept.")}>
        {c("归档", "Archive")}
      </Confirm>}
    </div>
    {tab === "use" && <Launch key={app.revision} app={app} inputs={page.inputs} incoming={page.prefill} />}
    {tab === "entries" && <Entries key={app.revision} app={app} calendar={page.calendar} board={page.board} initialScope={page.scope} />}
    {tab === "insight" && <Insights app={app} key={app.revision} />}
    {tab === "history" && <History appId={app.id} />}
    {tab === "versions" && <Versions key={app.revision} app={app} />}
    {app.archived && <RemoveApp key={app.shareEpoch} app={app} />}
  </div>;
}
