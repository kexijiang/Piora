"use client";

import { useMemo, useRef, useState } from "react";
import { prepareDefinition, type Mode } from "@/lib/studio/sharing/definition";
import type { Blueprint } from "@/lib/studio/types";
import { bindingFor, useDownload, useStudio } from "../state";
import { Button, Choice, Heading, Problem, Switcher, s } from "../UI";
import { ReviewFile } from "./Review";
import style from "./share.module.css";

export function ExportDefinition({ original, close }: { original: Blueprint; close: () => void }) {
  const { c, go, lang } = useStudio();
  const [mode, setMode] = useState<Mode>("share");
  const [title, rename] = useState(original.title);
  const [defaults, keep] = useState<string[]>([]);
  const [reviewed, acknowledge] = useState(false);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const download = useDownload();
  const choices = original.fields.filter(field => !!field.initial);
  const result = useMemo(() => {
    if (mode === "share" && !title.trim()) return {};
    try { return { file: prepareDefinition(original, { mode, title, defaults }) }; }
    catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, [original, mode, title, defaults]);
  const { file } = result;
  const caution = !!file?.review.alerts.length;
  const enabled = !!file && (!caution || reviewed);
  async function save() {
    if (!enabled || !file || saving) return;
    setSaving(true);
    try {
      if (await download(file.spec.title + ".piora.json", file.content, "application/json") && root.current) close();
    } finally { setSaving(false); }
  }

  return <div ref={root} className={s.box + " " + s.stack} data-definition-export="" aria-busy={saving} inert={saving || undefined}>
    <Heading actions={<Switcher<Mode> label={c("导出内容", "Export contents")} value={mode}
      items={[["share", c("分享副本", "Sharing copy")], ["original", c("完整定义", "Full definition")]]}
      onChange={value => { acknowledge(false); setMode(value); }} />}>
      {c("导出应用文件", "Export app file")}
    </Heading>
    {mode === "share" ? <div className={s.short}>
      <p className={s.hint}>{c("副本去掉说明、填写提示和默认值。参数名、选项、条件和步骤仍保留。原应用不变。",
        "The copy omits the description, hints and defaults. Names, options, conditions and steps remain. The original is unchanged.")}</p>
      <label className={s.field}><span>{c("副本名称", "Copy name")}</span>
        <input required maxLength={80} value={title} onChange={e => { acknowledge(false); rename(e.target.value); }} />
      </label>
      {!!choices.length && <details className={style.options}>
        <summary>{c("选择要保留的默认值", "Choose which defaults to keep")} · {defaults.length} / {choices.length}</summary>
        <div className={s.short}>
          {choices.map(field => <Choice key={field.name} checked={defaults.includes(field.name)} onChange={value => {
            acknowledge(false);
            keep(value ? [...defaults, field.name] : defaults.filter(item => item !== field.name));
          }}>
            <bdi>{field.name}</bdi> · <bdi className={style.value}>{field.initial}</bdi>
          </Choice>)}
        </div>
      </details>}
    </div> : <p className={s.hint}>{c("保留当前版本的名称、说明、表单默认值、填写提示和全部步骤。",
      "Keeps this version’s name, description, form defaults, hints and all steps.")}</p>}
    {file && <ReviewFile review={file.review} content={file.content} />}
    <Problem error={result.error} />
    <div className={s.short}>
      <p className={s.meta}>{c("这是明文文件。项目绑定、模型配置、授权、资料库、记录和自动规则不随文件导出。分享前请检查文字中是否另有私人信息。",
        "This plain-text file excludes bindings, model settings, permissions, sources, entries and triggers. Check the text for private information before sharing.")}</p>
      {caution && <Choice checked={reviewed} onChange={acknowledge}>
        {c("我已核对提示的内容，仍要导出这份文件。", "I checked the flagged content and want to export this file.")}
      </Choice>}
      <div className={s.row}>
        <Button small variant="plain" onClick={close}>{c("取消导出", "Cancel export")}</Button>
        <span className={s.grow} />
        <Button small disabled={!file} onClick={() => {
          if (file) go({ view: "editor", draft: { spec: file.spec, binding: bindingFor(lang), from: "copy" } });
        }}>{c("在新草稿中修改", "Edit as new draft")}</Button>
        <Button variant="primary" small icon="download" onClick={save} disabled={!enabled || saving}>
          {c("下载应用文件", "Download app file")}
        </Button>
      </div>
    </div>
  </div>;
}
