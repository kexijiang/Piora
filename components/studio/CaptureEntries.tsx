"use client";

import { useState } from "react";
import { captureLimit, captureLines, captureRequest, type Suggestions } from "@/lib/studio/capture-rows";
import type { Usage } from "@/lib/studio/types";
import { useAvailableModels } from "./Forms";
import { post } from "./client";
import { localError } from "./labels";
import { usePageState, useRequest, useStudio, type Page } from "./state";
import { Button, Cost, Empty, Notice, Problem, Switcher, Title, s } from "./UI";
import { ReviewEntries } from "./ReviewEntries";

type Proposal = Suggestions & {usage?: Usage;appId:string;revision:number};
type Mode = "local" | "model";
export function CaptureEntries({page}:{page:Extract<Page,{view:"extract"}>}) {
  const {c,go,state,settings}=useStudio();
  const apps=state.apps.filter(app=>!app.archived && app.spec.fields.length);
  const [text,edit]=usePageState("source",page.text);
  const [id,choose]=usePageState("app",page.appId ?? "");
  const [mode,toggle]=usePageState<Mode>("method","local");
  const [target,column]=usePageState("target","");
  const [proposal,propose]=useState<Proposal>();
  const [picked,select]=useState("");
  const request=useRequest();
  const local=mode==="local";
  const app=apps.find(item=>item.id===id);
  const fields=app?.spec.fields ?? [];
  const columns=fields.filter(f=>f.kind==="text" || f.kind==="multiline");
  const first=columns.find(f=>f.name===target)?.name || columns[0]?.name || "";
  const models=useAvailableModels(!local && !proposal);
  const model=picked || (models.current && models.current.provider+"/"+models.current.id);
  const exists=!!model && models.list.some(m=>m.provider+"/"+m.id===model);
  const busy=request.busy;
  const ready=app && text.trim() && (local ? first : exists);
  function reset() {
    propose(undefined);
    request.setError("");
  }
  function parse() {
    if (!app || !ready || busy) return;
    const revision=app.revision;
    if (local) {
      try { propose({...captureLines(fields,first,text),appId:id,revision}); }
      catch (error) { request.setError(localError(error,c)); }
    } else {
      void request.execute(signal=>{
        captureRequest(fields,text);
        return post<Suggestions & {usage:Usage}>("entry.extract",{
          appId:id,appRevision:revision,model,text,
        },signal);
      },result=>propose({...result,appId:id,revision}),false);
    }
  }
  const stale=!!proposal && (proposal.appId!==app?.id || proposal.revision!==app?.revision);
  if (proposal) return <div className={s.stack}>
    <Title title={c("核对记录","Review entries")} subtitle={<>
      {page.title} → {app?.spec.title} · v{proposal.revision}
      {proposal.usage && <div><Cost usage={proposal.usage}/></div>}
    </>} actions={<Button small onClick={reset}>{c("重新整理","Start over")}</Button>} />
    {stale ? <Notice warning>{c("表单已经变化。请重新整理，原文还在。","The form changed. Start over with your original text.")}</Notice> :
    <>
      {!!proposal.discarded && <Notice warning>
        {proposal.discarded}{c(" 条建议找不到原文或格式不符，已排除。"," proposals without matching text or valid structure were excluded.")}
      </Notice>}
      {app && !!proposal.items.length ? <ReviewEntries app={app} text={text} items={proposal.items} model={!local} /> :
        <Empty icon="file-search" title={c("没有可核对的记录","No entries to review")}>
          {c("检查原文和目标列，或改用本地按行拆分。","Review the source and columns or use local line splitting.")}
        </Empty>}
    </>}
  </div>;
  return <div className={s.stack} data-entry-extract="">
    <Title title={c("整理成记录","Extract entries")} subtitle={page.title} />
    {page.clipped && <Notice warning>{c("当前只有部分原文。请核对范围，也可以返回选中一段后再试。","This excerpt is incomplete. Check the text or select a shorter passage.")}</Notice>}
    <label className={s.field}>
      <span>{c("添加到","Destination")}</span>
      <select disabled={busy || !!page.appId} value={app?.id || ""} onChange={e=>{choose(e.target.value);column("");reset();}}>
        <option value="" disabled>{c("选择已有表格","Choose an existing table")}</option>
        {apps.map(a=><option value={a.id} key={a.id}>{a.spec.title}</option>)}
      </select>
    </label>
    {id && !app && <Notice warning>{c("表格已归档或已移除。","This table is archived or unavailable.")}</Notice>}
    <div className={s.row}>
      <Switcher<Mode> label={c("整理方式","Method")} value={mode} disabled={busy}
        items={[["local",c("按行拆分","Split by line")],["model",c("AI 提取","Extract with AI")]]}
        onChange={n=>{toggle(n);reset();}}/>
      {local && app && !!first && <label className={s.row}>
        <span className={s.meta}>{c("每行填入","Put each line in")}</span>
        <select value={first} disabled={busy} style={{width:"auto",maxWidth:"100%"}} onChange={e=>{column(e.target.value);reset();}}>
          {columns.map(f=><option key={f.name}>{f.name}</option>)}
        </select>
      </label>}
      {!local && <>
        <label className={s.field+" "+s.grow}>
          <select disabled={busy} value={exists ? model : ""} aria-label={c("本次提取模型","Extraction model")} onChange={e=>{select(e.target.value);reset();}}>
            <option value="" disabled>{models.list.length || models.data || models.error ? c("请选择可用模型","Choose a model") : c("正在读取模型…","Loading models…")}</option>
            {models.list.map(m=><option key={m.provider+"/"+m.id} value={m.provider+"/"+m.id}>
              {m.providerName || m.provider} / {m.name || m.id}
            </option>)}
          </select>
        </label>
        <Button small icon="setting" variant="plain" disabled={busy} onClick={()=>settings("models")}>{c("模型设置","Model settings")}</Button>
      </>}
    </div>
    {local ? app && !first ? <Notice>{c("此表格没有文本列。请选择其他表格或使用 AI 提取。","No text field in this table. Try another table or extract with AI.")}</Notice> :
      <p className={s.hint}>{c("每个非空行是一条记录。只在本机拆分，其他列留给你填写。一次最多 40 条。","Each non-empty line becomes an entry. Other fields start blank. Up to 40 lines, all local.")}</p> :
      <>
        <Problem error={models.error || models.data?.modelError} retry={models.refresh}/>
        <Notice>{c("点「发送并提取」会把下方原文、列名、字段类型和备选项发给所选模型。请先去除私密内容。已有记录、默认值和应用步骤保留在本机。模型不能调用工具。",
          "Send & extract sends only the text, column names, types and choices to your selected model. Remove private information first. No tools, defaults, existing rows or app steps are shared.")}</Notice>
        {app && <details className={s.hint}>
          <summary>{c("核对将发送的列和选项","Review columns and choices")}</summary>
          {fields.map(f=><p key={f.name}>{f.name}{f.choices && " · "+f.choices.join(" / ")}</p>)}
        </details>}
      </>}
    <label className={s.field}>
      <span>{c("原文","Source text")} · {text.length.toLocaleString()} / 16,000</span>
      <textarea value={text} aria-label={c("原文","Source text")} readOnly={busy} rows={8} spellCheck={false}
        placeholder={c("粘贴会议里的事项、读书笔记或项目进展。","Paste meeting actions, notes or a project update.")}
        onChange={e=>{edit(e.target.value);reset();}} />
    </label>
    {text.length>captureLimit && <Notice warning>{c("请缩短到 16,000 字以内。","Shorten the text to 16,000 characters.")}</Notice>}
    <Problem error={request.error} />
    <div className={s.row}>
      {busy ? <Button icon="stop" onClick={request.cancel}>{c("停止提取","Stop extraction")}</Button> :
        <Button icon={local ? "list-check" : "sparkles"} variant="primary" onClick={parse} disabled={!ready || text.length>captureLimit}>
          {local ? c("预览记录","Preview entries") : c("发送并提取","Send & extract")}
        </Button>}
      <span className={s.meta}>{c("核对后再导入，最多 40 条。","Review up to 40 entries before importing.")}</span>
      <span className={s.grow} />
      {!busy && !page.appId && <Button variant="plain" small onClick={()=>go({view:"new"})}>{c("新建应用","New app")}</Button>}
    </div>
  </div>;
}
