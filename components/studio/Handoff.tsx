"use client";

import type { RefObject } from "react";
import { shareableResult } from "@/lib/studio/relay-policy";
import type { RelatedRun, RunDetail } from "@/lib/studio/types";
import { accepts, firstDestination } from "@/lib/studio/draft-inputs";
import { DraftTemplates, InputReview } from "./drafts/InputReview";
import { useExcerpt } from "./Quote";
import { FillButton } from "./fill/FillButton";
import { usePageState, useStudio, type Transfer } from "./state";
import { engine, fieldName, stamp } from "./labels";
import { Badge, Button, Empty, Glyph, Heading, Notice, SearchBox, Title, s } from "./UI";

export function ContinueWith({ title, text, source, reader, label, fromApp }: Transfer & {
  reader?: RefObject<HTMLElement | null>; label?: string;
}) {
  const { c, go, state } = useStudio();
  const excerpt = useExcerpt(reader);
  const value = excerpt || text;
  if (!value.trim() || !state.apps.some(a => !a.archived && a.spec.fields.length)) return null;
  return <Button small icon="arrowright" data-continue-with="" onMouseDown={e => e.preventDefault()}
    onClick={() => go({ view:"handoff",item:{title,text:value,source,fromApp} })}>
    {label ?? (excerpt ? c("用选中内容填表","Use selection in an app") : c("交给应用","Use in an app"))}
  </Button>;
}

export function HandoffPage({ item }: {item: Transfer}) {
  const { c, go, state } = useStudio();
  const source=state.apps.find(a=>a.id===item.fromApp?.appId && a.revision===item.fromApp.sourceRevision &&
    !a.archived && shareableResult(a.spec));
  const [query, search] = usePageState("query","");
  const list = state.apps.filter(a => !a.archived && a.spec.fields.length);
  const [appId, select] = usePageState("app",() => {
    if (!item.source) return firstDestination(list,item.text,item.title);
    const compatible=list.filter(a=>a.spec.fields.some(field=>accepts(field,item.text)));
    return (compatible.find(a=>a.spec.title!==item.title) ?? compatible[0] ?? list[0])?.id ?? "";
  });
  const [fieldNamePicked, choose] = usePageState("field","");
  const [text, edit] = usePageState("text",item.text);
  const matches = list.filter(a => (a.spec.title + " " + a.spec.fields.map(f => f.name).join(" "))
    .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const app = matches.find(a => a.id === appId) ?? (!appId ? matches[0] : undefined);
  const fields = app?.spec.fields ?? [];
  const field = fields.find(f => f.name === fieldNamePicked) ??
    (!fieldNamePicked ? fields.find(f => accepts(f,item.text)) ?? fields[0] : undefined);
  const compatible = !!field && accepts(field,text);
  return <div className={s.stack}>
    <Title title={c("交给应用","Use in an app")} subtitle={c("来自 ","From ") + item.title} />
    <div className={s.split}>
      <section className={s.box+" "+s.stack}>
        <Heading actions={<Button small variant="plain" onClick={() => edit(item.text)}>{c("还原原文","Restore original")}</Button>}>
          {c("核对这段内容","Review text")}
        </Heading>
        {item.fromDraft && <p className={s.hint}>{c("只使用这里的文字。原草稿和附件保留在对话里，修改此处不会发送消息。","Only this text is used. The draft and its attachments stay in chat. Editing here sends nothing.")}</p>}
        <label className={s.field}>
          <span>{c("将要填入的文字","Text to insert")}</span>
          <textarea aria-label={c("将要填入的文字", "Text to insert")} rows={9} value={text} onChange={e => edit(e.target.value)} />
        </label>
        <p className={s.meta}>{text.length.toLocaleString()} {c("字","characters")} · {c("可以删减、改写或只保留需要的一段。","Trim or edit to include only what you need.")}</p>
        <div className={s.row}><FillButton text={text} label={c("用这段话做模板","Make a template from this text")} /></div>
      </section>
      <section className={s.stack}>
        {item.fromDraft && !list.length ? <DraftTemplates text={text}/> : <>
        <Heading>{c("选择应用和参数","Choose an app and input")}</Heading>
        {list.length > 5 && <SearchBox placeholder={c("搜索应用或参数","Find an app or input")} value={query} onChange={q => {
          search(q); select(""); choose("");
        }} />}
        {matches.length ? <>
          <label className={s.field}>
            <span>{c("目标应用","Destination app")}</span>
            <select aria-label={c("目标应用","Destination app")} value={app?.id ?? ""} onChange={e => {select(e.target.value); choose("");}}>
              {!app && <option value="">{c("重新选择应用","Choose again")}</option>}
              {matches.map(a => <option key={a.id} value={a.id}>{a.spec.title} · v{a.revision}</option>)}
            </select>
          </label>
          {app && <>
            <div className={s.row}>
              <Glyph icon={app.spec.icon}/>
              <div className={s.grow}><strong>{engine(app.spec,c)}</strong><p className={s.hint}>{app.spec.description}</p></div>
            </div>
            <InputReview app={app} key={app.id+":"+app.revision} text={text} title={item.title} single={!!item.source}>
            <label className={s.field}>
              <span>{c("填入参数","Destination input")}</span>
              <select aria-label={c("填入参数","Destination input")} value={field?.name ?? ""} onChange={e => choose(e.target.value)}>
                {!field && <option value="">{c("重新选择参数","Choose again")}</option>}
                {fields.map(f => <option key={f.name} value={f.name}>{f.name} · {fieldName(f.kind,c)}</option>)}
              </select>
            </label>
            {field && !compatible && <Notice warning>{
              field.kind === "multiline" ? c("请填写 1 到 12,000 字的正文。","Enter up to 12,000 characters.") :
              field.kind === "text" ? c("短文本只能有一行，最多 500 字。","Use one line of up to 500 characters.") :
              field.kind === "choice" ? c("请使用其中一个选项 · ","Use one of these options · ") + field.choices?.join(" / ") :
              field.kind === "date" ? c("请使用日期格式 YYYY-MM-DD。","Use YYYY-MM-DD.") :
              c("请只保留一个数字。","Enter a single number.")
            }</Notice>}
            <Notice>{c("下一步只预填表单。你可以继续编辑，点击「运行应用」后才会执行。","This only fills a form. Edit the inputs and choose Run app when ready.")}</Notice>
            <div className={s.row+" "+s.end}>
              {source && source.id!==app.id && field?.kind==="multiline" &&
                <Button icon="zap" onClick={()=>go({view:"rule",appId:app.id,relay:{kind:"completed",appId:source.id,
                  sourceRevision:source.revision,field:field.name,mode:"review"}})}>
                  {c("设置今后自动接收","Set up future transfers")}
                </Button>}
              <Button variant="primary" icon="arrowright" disabled={!compatible} onClick={() => {
                if (!field || !compatible) return;
                go({view:"app",id:app.id,inputs:{[field.name]:text},
                  prefill:{title:item.title,source:item.source,field:field.name,appRevision:app.revision}});
              }}>{c("填入表单","Fill form")}</Button>
            </div>
            </InputReview>
          </>}
        </> : <Empty title={c("没有匹配的应用","No matching apps")} icon="search" />}
        </>}
      </section>
    </div>
  </div>;
}

export function RelatedTasks({ run, showAll }: { run: RunDetail; showAll?: () => void }) {
  const { c, go, lang } = useStudio();
  if (!run.parent && !run.children?.length) return null;
  function link(item: RelatedRun, prior: boolean) {
    return <button type="button" className={s.click+" "+s.line} key={item.id} onClick={() => go({view:"run",id:item.id})}>
      <span className={s.meta}>{prior ? c("来自","From") : c("交给","To")}</span>
      <span className={s.grow}><strong>{item.title}</strong><span className={s.meta}> · {stamp(item.started,lang)}</span>
        <span className={s.hint} style={{display:"block"}}>{item.field} · {item.verbatim ? c("使用原文","Original text") : c("经过编辑","Edited")}</span></span>
      <Badge status={item.state} />
    </button>;
  }
  return <section className={s.short} data-related-tasks="">
    <Heading actions={run.moreChildren && showAll && <Button variant="plain" small onClick={showAll}>{c("全部后续任务","All follow-ups")}</Button>}>
      {c("关联任务","Related tasks")}
    </Heading>
    <div className={s.list}>{run.parent && link(run.parent,true)}{run.children?.map(child => link(child,false))}</div>
  </section>;
}
