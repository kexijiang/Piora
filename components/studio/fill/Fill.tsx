"use client";

import { useMemo, useRef, useState } from "react";
import {
  compileFill, invalidName, occurrences, parts, placementLimit, revise, sourceLimit,
  type Blank, type Output, type Range,
} from "@/lib/studio/fill/plan";
import { bindingFor, usePageState, useStudio, type Page } from "../state";
import { Action, Button, Choice, CopyButton, Heading, Notice, Switcher, Title, s } from "../UI";
import style from "./fill.module.css";

type PageProps = Extract<Page, { view: "fill" }>;
type Samples = Record<string, string>;

function build(text: string, blanks: Blank[], title: string, mode: Output, lang: "zh-CN" | "en") {
  if (!blanks.length) return {};
  try { return { spec: compileFill(text, blanks, title, mode, lang) }; }
  catch (e) { return { error: e instanceof Error ? e.message : "invalid" }; }
}

function Preview({ text, blanks, samples, mode }: {
  text: string; blanks: Blank[]; samples: Samples; mode: Output;
}) {
  const { c } = useStudio();
  const pieces = parts(text, blanks);
  const display = pieces.map(piece => {
    if (piece.name === undefined) return piece.text;
    return samples[piece.name]?.trim() ? samples[piece.name] : "〈" + piece.name + "〉";
  });
  const oversized = display.reduce((len, part) => len + part.length, 0) > 24_000;
  const filled = blanks.length > 0 && !oversized && blanks.every(item => samples[item.name]?.trim());
  return <div className={s.shade + " " + s.short}>
    <Heading actions={filled && <CopyButton text={display.join("")} label={c("复制试填文本", "Copy example")} />}>
      {mode === "text" ? c("试填结果", "Preview") : c("模型将收到的正文", "Prompt preview")}
    </Heading>
    {oversized ? <Notice warning>{c("试填后超过 24,000 字，请缩短内容。", "Shorten the example to fit in 24,000 characters.")}</Notice> :
      <pre className={style.preview} data-fill-preview="">{pieces.map((p, i) =>
        p.name === undefined ? p.text : <mark key={i} title={p.name}>{display[i]}</mark>)}</pre>}
  </div>;
}

export function Fill({ page }: { page: PageProps }) {
  const { c, lang, go } = useStudio();
  const [text, edit] = usePageState("original", () => (page.text ?? "").replace(/\r\n?/g, "\n"));
  const [title, rename] = usePageState("title", "");
  const [mode, choose] = usePageState<Output>("mode", "text");
  const [blanks, setBlanks] = usePageState<Blank[]>("blanks", []);
  const [samples, setSamples] = usePageState<Samples>("samples", {});
  const [selection, select] = useState<Range>();
  const [name, setName] = useState("");
  const [all, setAll] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const options = useMemo(() => selection ? occurrences(text, selection, blanks) : [], [text, selection, blanks]);
  const picked = all ? options : options.slice(0, 1);
  const count = blanks.reduce((n, blank) => n + blank.places.length, 0);
  const invalid = invalidName(name, blanks);
  const apply = picked.length > 0 && !invalid && count + picked.length <= placementLimit && blanks.length < 24;
  const { spec, error } = useMemo(() => build(text, blanks, title, mode, lang), [text, blanks, title, mode, lang]);
  const clearSelection = () => { select(undefined); setAll(true); };
  function changeText(next: string, caret = next.length) {
    const moved = revise(text, next, caret, blanks);
    setBlocked(!moved);
    clearSelection();
    if (!moved) return;
    setBlanks(moved);
    edit(next);
  }
  function remove(blank: Blank) {
    setBlanks(blanks.filter(item => item !== blank));
    const copy = { ...samples };
    delete copy[blank.name];
    setSamples(copy);
    setBlocked(false);
    clearSelection();
  }
  function mark() {
    if (!apply || !selection) return;
    setBlanks([...blanks, { name: name.trim(), places: picked }]);
    setName("");
    setBlocked(false);
    clearSelection();
    const pos = selection.end;
    area.current?.focus({ preventScroll: true });
    area.current?.setSelectionRange(pos, pos);
  }
  const hint = blanks.length >= 24 ? c("最多设置 24 个参数。", "Up to 24 inputs.")
    : selection && !options.length ? c("请选择完整的文字，避开已标记的部分和空白。", "Select whole characters outside marked passages.")
    : invalid === "duplicate" ? c("这个参数名已用过。", "That name is already in use.")
    : invalid && name ? c("请换个名称，避开大括号、@ 开头和保留名。", "Avoid braces, reserved names or an initial @.")
    : count + picked.length > placementLimit ? c("最多标记 128 处，可取消同步替换。", "At most 128 places. Try a single occurrence.")
    : "";
  return <div className={s.stack} data-fill-template="">
    <Title icon="pen" title={c("填空模板", "Fill-in template")}
      subtitle={c("选中每次会变的文字，给它起个名字。下次只需要填空。", "Select what changes and name it. Next time, just fill in the blanks.")} />
    <div className={style.columns}>
      <div className={s.stack}>
        <div className={s.box + " " + s.short}>
          <Heading actions={!text && <Button small variant="plain" onClick={() =>
            changeText(c("《渡口》的校样已经整理好，请在周五前反馈。收到后我会更新《渡口》的定稿。",
              "The proof of Northbound is ready. Please reply by Friday so I can update the final copy of Northbound."))}>
            {c("填入示例", "Try example")}
          </Button>}>{c("标记原文", "Mark the original")}</Heading>
          <textarea rows={6} aria-label={c("模板原文", "Original text")} ref={area} value={text}
            placeholder={c("粘贴通知、邮件、常用提问或一段文案…", "Paste an email, prompt or other text…")}
            onChange={e => changeText(e.target.value, e.target.selectionEnd)}
            onSelect={e => {
              const { selectionStart: start, selectionEnd: end } = e.currentTarget;
              select(start < end ? { start, end } : undefined);
              setAll(true);
            }} />
          <p className={s.meta}>
            {text.length.toLocaleString(lang)} / 10,000 · {blanks.length
              ? c("可以编辑固定文字，或继续选中其他内容。", "Edit the fixed text or select another passage.")
              : c("先删去私密内容。可用鼠标或 Shift 加方向键选中文字。", "Remove private details first. Select with the mouse or Shift and the arrow keys.")}
          </p>
          {text.length > sourceLimit && <Notice warning>{c("原文过长，请删减到 10,000 字以内。", "Shorten the original to 10,000 characters.")}</Notice>}
          {blocked && <p className={s.hint} role="status">{c("已保留原文。请避开已标记的文字，或先移除对应参数。原文最多 10,000 字。",
            "Original preserved. Edit outside marked text or remove its input first. Limit: 10,000 characters.")}</p>}
          <form className={s.short} onSubmit={event => { event.preventDefault(); mark(); }}>
            {selection && !!options.length && <div className={style.selection}>
              <span>{c("已选", "Selected")}</span><bdi>{text.slice(selection.start, selection.end)}</bdi>
            </div>}
            <div className={style.add}>
              <label className={s.field}>
                <span>{c("参数名称", "Input name")}</span>
                <input value={name} maxLength={40} placeholder={c("例如，书名", "e.g. Title")} autoComplete="off"
                  onChange={event => setName(event.target.value)} />
              </label>
              <Button type="submit" icon="plus" disabled={!apply}>{c("设为参数", "Mark as input")}</Button>
            </div>
            {options.length > 1 && <Choice checked={all} onChange={setAll}>
              {c("同步替换相同文字，共 ", "Replace matching text in all ")}{options.length}{c(" 处", " places")}
            </Choice>}
            {hint && <p role="status" className={s.hint}>{hint}</p>}
          </form>
        </div>
        <label className={s.field}>
          <span>{c("模板名称", "Template name")}</span>
          <input value={title} maxLength={80} autoComplete="off" placeholder={c("我的填空模板", "My fill-in template")}
            onChange={e => rename(e.target.value)} />
        </label>
        <div className={s.short}>
          <div className={s.row}>
            <b>{c("运行时", "On each run")}</b>
            <Switcher<Output> label={c("运行时", "On each run")} value={mode} onChange={choose}
              items={[["text", c("只替换文字", "Fill locally")], ["prompt", c("交给模型", "Ask a model")]]} />
          </div>
          <p className={s.hint}>{mode === "text"
            ? c("在本机生成文本，无需配置模型。", "Produces text locally without a model.")
            : c("保存后每次运行会把填好的正文发送给所选模型。此处只预览，不调用模型。", "Each run will send the filled text to the selected model. Previewing sends nothing.")}</p>
        </div>
      </div>
      <div className={s.stack}>
        {text.length <= sourceLimit && text.trim() && <Preview text={text} blanks={blanks} samples={samples} mode={mode} />}
        <div className={s.short}>
          <Heading actions={<span className={s.meta}>{blanks.length} / 24</span>}>{c("试填参数", "Try the inputs")}</Heading>
          <p className={s.hint}>{c("标出的文字和试填值不随模板保存。请核对未标记的部分。", "Marked text and sample values are excluded. Review the remaining text.")}</p>
          {blanks.map(blank => {
            const field = blank.places[0];
            const long = field.end - field.start > 500 || text.slice(field.start, field.end).includes("\n");
            const props = { value: samples[blank.name] ?? "", maxLength: long ? 12_000 : 500,
              "aria-label": c("试填 ", "Try ") + blank.name, autoComplete: "off", placeholder: c("仅预览", "Preview only") };
            return <div key={blank.name} className={style.input}>
              <label className={s.field}>
                <span><bdi>{blank.name}</bdi> · {blank.places.length}{c(" 处", " places")}</span>
                {long ? <textarea {...props} rows={2} onChange={e => setSamples({ ...samples, [blank.name]: e.target.value })} />
                  : <input {...props} onChange={e => setSamples({ ...samples, [blank.name]: e.target.value })} />}
              </label>
              <Action icon="delete" label={c("移除参数 ", "Remove input ") + blank.name} onClick={() => remove(blank)} />
            </div>;
          })}
        </div>
        {error && <Notice warning>{error === "placeholder"
          ? c("原文中还有双大括号引用，请选中整段引用设为参数，或先移除它。", "Mark the entire double-brace reference as an input or remove it from the original.")
          : error === "size" ? c("替换后超过 10,000 字，请减少标记或缩短名称。", "The template exceeds 10,000 characters. Use fewer places or shorter names.")
          : c("请核对原文和标记。", "Check the original and marked passages.")}</Notice>}
        <div className={s.row}>
          <span className={s.grow} />
          <Button variant="primary" disabled={!spec} onClick={() => {
            if (spec) go({ view: "editor", draft: { spec, binding: bindingFor(lang, undefined, page.source), from: page.source ? "chat" : "template" } });
          }}>{c("检查应用草稿", "Review app draft")}</Button>
        </div>
      </div>
    </div>
  </div>;
}
