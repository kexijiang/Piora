"use client";

import { useMemo, useRef, useState } from "react";
import { captureLimit } from "@/lib/studio/capture-rows";
import { fromConversation } from "@/lib/studio/templates";
import type { Blueprint, ContextSeed, Usage } from "@/lib/studio/types";
import { UseTables } from "./CollectTable";
import { FillButton } from "./fill/FillButton";
import { ContinueWith } from "./Handoff";
import { post } from "./client";
import { bindingFor, usePageState, useRequest, useStudio, type Draft } from "./state";
import { Button, Confirm, Notice, Problem, Title, s } from "./UI";

const maxSource=500_000;
const appField=12_000;
const maxDesign=14_000;

function Passage({label,rows,original,text,set,busy,source,make}:{
  source?:string;make:string;
  label:string;rows:number;original:string;text:string;set:(value:string)=>void;busy:boolean;
}) {
  const {c,lang}=useStudio();
  const field=useRef<HTMLTextAreaElement>(null);
  const [selection,select]=useState("");
  const adjust=(value:string)=>{
    select("");
    set(value);
    requestAnimationFrame(()=>{
      field.current?.focus({preventScroll:true});
      field.current?.setSelectionRange(0,0);
      if (field.current) field.current.scrollTop=0;
    });
  };
  return <div className={s.short} data-turn-field={label}>
    <label className={s.field}>
      <span className={s.row}><bdi>{label}</bdi><span className={s.meta}>{text.length.toLocaleString(lang)}{c(" 字"," chars")}</span></span>
      <textarea aria-label={label} ref={field} rows={rows} value={text} disabled={busy}
        onChange={event=>{ select(""); set(event.target.value); }}
        onSelect={event=>{
          const { value,selectionStart:start,selectionEnd:end }=event.currentTarget;
          const part=value.slice(start,end);
          select(part.trim() && part!==value ? part : "");
        }} />
    </label>
    <div className={s.row}>
      <FillButton source={source} text={text} label={make} disabled={busy} />
      {!!selection && <Button small disabled={busy} icon="check" onMouseDown={event=>event.preventDefault()} onClick={()=>adjust(selection)}>
        {c("只保留选中内容","Keep selection")} · {selection.length.toLocaleString(lang)}
      </Button>}
      {text!==original && <Confirm small disabled={busy} prompt={c("用本轮原文替换这里的修改？","Replace your edits with the original text?")}
        onConfirm={()=>adjust(original)}>{c("恢复原文","Restore original")}</Confirm>}
    </div>
  </div>;
}

export function Capture({ seed }: { seed: ContextSeed }) {
  const { c, go, lang, toast, openSession, settings } = useStudio();
  const [text, setText] = usePageState("question",seed.text);
  const [reply, setReply] = usePageState("reply",seed.reply ?? "");
  const [title, setTitle] = usePageState("name",()=>
    (seed.text || seed.reply || "").trim().split(/\r?\n/,1)[0].slice(0, 48).replace(/[\uD800-\uDBFF]$/,""));
  const { execute, busy, cancel, error } = useRequest();
  const size = text.length + reply.length + (text && reply ? 2 : 0);
  const request = useMemo(()=>size>maxDesign ? "" : JSON.stringify({ title, question: text, example: reply }),[size,title,text,reply]);
  const oversized = !request || request.length > maxDesign;
  const binding = bindingFor(lang, undefined, seed.sessionId);
  const current = { ...seed, title, text, reply };
  const noText = !text.trim() && !reply.trim();
  const manual = text.trim().length<=appField;
  const entryText = reply.trim() ? reply : text;
  const editor = (spec: Blueprint) => go({ view: "editor", draft: { spec: { ...spec, title: title.trim() || spec.title }, binding, from: "chat" } });
  return <div className={s.stack}>
    <Title title={c("保存到工作室", "Save to Studio")} subtitle={c("先删去私密内容，再选择这次问答的用途。", "Remove sensitive details and choose what to keep.")}
      actions={seed.sessionId && <Button small variant="plain" icon="chat-bubble" onClick={() => openSession(seed.sessionId!)}>{c("原会话", "Original chat")}</Button>} />
    <label className={s.field}><span>{c("名称", "Name")}</span><input value={title} disabled={busy} maxLength={80} onChange={e => setTitle(e.target.value)} /></label>
    <Passage source={seed.sessionId} make={c("用提问做模板","Template from question")} label={c("你的提问","Your question")} rows={3} original={seed.text} text={text} set={setText} busy={busy} />
    <Passage source={seed.sessionId} make={c("用回复做模板","Template from answer")} label={c("回复示例","Answer example")} rows={6} original={seed.reply ?? ""} text={reply} set={setReply} busy={busy} />
    <div className={s.hint}>{c("模型提取会发送上面的文本。手动创建只使用名称和提问，不调用模型。", "Extraction sends the text above to your model. Manual creation uses just the name and question locally.")}</div>
    {(oversized || !manual) && <Notice warning>
      <p>{c("选中需要的文字后点「只保留选中内容」。可以随时恢复原文。","Select text and use Keep selection. You can restore the original.")}</p>
      {size>maxSource && <p>{c("两段文字合计超过 50 万字，请分段保存到资料库。","The combined text exceeds 500,000 characters. Save it in parts.")}</p>}
      {!manual && <p>{c("手动创建时，提问最多 12,000 字。","Manual creation accepts a question of up to 12,000 characters.")}</p>}
      {oversized && <p>{c("模型提取的请求最多 14,000 字，含名称、提问、回复和格式。","Extraction accepts 14,000 characters including the title, question, reply and formatting.")}</p>}
    </Notice>}
    <Problem error={error} />
    {error && <div><Button variant="plain" small icon="setting" onClick={()=>settings("models")}>{c("模型设置","Model settings")}</Button></div>}
    <div className={s.row}>
      <Button icon="database" disabled={busy || noText || size>maxSource} onClick={() => go({ view: "add-source", seed: current })}>{c("存入资料库", "Save to library")}</Button>
      {!busy && entryText.length<=captureLimit && <UseTables text={entryText} title={title || c("对话片段","Chat excerpt")} />}
      {!busy && reply.length<=appField && <ContinueWith title={title || c("对话回复","Chat reply")} text={reply} label={c("用回复填表","Use reply in an app")} />}
      <span className={s.grow} />
      <Button disabled={busy || !manual} onClick={() => editor(fromConversation(current, lang))}>{c("手动创建", "Create manually")}</Button>
      {busy ? <Button onClick={cancel}>{c("停止提取", "Stop")}</Button> :
        <Button variant="primary" icon="sparkles" disabled={oversized || noText} onClick={() =>
          void execute(signal => post<Pick<Draft,"spec"> & { usage: Usage }>("app.design", { request, binding }, signal), result => {
            toast(c("已提取应用草稿", "Draft extracted") + " · " + result.usage.model);
            editor(result.spec);
          }, false)}>{c("提取为应用", "Extract app")}</Button>}
    </div>
  </div>;
}
