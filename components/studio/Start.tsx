"use client";

import { useMemo, useRef, useState } from "react";
import type { Blueprint, Usage } from "@/lib/studio/types";
import { templates } from "@/lib/studio/templates";
import { localSuggestions, outlineDraft, outlineExample } from "@/lib/studio/outline";
import { parsePortable } from "@/lib/studio/validation";
import { post } from "./client";
import { FillButton } from "./fill/FillButton";
import { fieldName, localError } from "./labels";
import { bindingFor, usePageState, useRequest, useStudio } from "./state";
import { useAvailableModels } from "./Forms";
import { Button, Problem, s, Switcher } from "./UI";
import home from "./home.module.css";

export function FromTable() {
  const { c, go } = useStudio();
  return <Button small variant="plain" icon="database" onClick={()=>go({view:"table"})}>{c("从表格创建","From a table")}</Button>;
}
export function ImportApp() {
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
type Mode = "outline" | "design";

function LocalFields({ spec }: { spec: Blueprint }) {
  const { c } = useStudio();
  return <div className={s.short} data-outline-preview="">
    <div className={home.columns}>
      {spec.fields.slice(0,8).map(f => <span key={f.name}>{f.name}<small>{fieldName(f.kind,c)}</small></span>)}
      {spec.fields.length > 8 && <span>+{spec.fields.length-8}</span>}
    </div>
    <p className={s.meta}>{c("第一列必填。下一步可修改列名、类型和选项。","The first column is required. Edit names, types and choices next.")}</p>
  </div>;
}

export function Start({ initial }: { initial?: string }) {
  const { c, go, lang, settings, toast } = useStudio();
  const [mode, select] = usePageState<Mode>("creation-mode",initial ? "design" : "outline");
  // The local outline must never silently become an AI prompt after switching modes.
  const [outline, editColumns] = usePageState("creation-outline","");
  const [prompt, editPrompt] = usePageState("creation-request",initial || "");
  const local = mode === "outline";
  const value = local ? outline : prompt;
  const model = useAvailableModels(!local);
  const { execute, error, setError, busy, cancel } = useRequest();
  const area = useRef<HTMLTextAreaElement>(null);
  const binding = bindingFor(lang);
  const example = local ? outlineExample(lang === "zh-CN") :
    c("帮我做一个写作进度表，每次填章节和字数，自动计算稿费。", "Track each chapter, word count and estimated writing fee.");
  const plan = local && outline.trim() ? outlineDraft(outline,lang) : undefined;
  const items = useMemo(()=>templates(lang),[lang]);
  const suggested = plan?.error || (!local && !busy && !model.current) ? localSuggestions(items,value) : [];
  const ready = !busy && (local ? !!plan?.spec : !!model.current && !!value.trim());
  function blank() {
    const spec: Blueprint = {
      title: "", description: "", icon: "list",
      fields: [{ name: c("内容", "Content"), kind: "multiline", required: true }],
      steps: [{ kind: "record", title: c("保存记录", "Save entry"), text: "" }],
    };
    go({ view: "editor", draft: { spec, binding }, prompt: local ? undefined : prompt });
  }
  function change(text: string) {
    if (local) editColumns(text);
    else editPrompt(text);
    setError("");
  }
  function submit() {
    if (!ready) return;
    if (local) {
      if (plan?.spec) go({ view: "editor", draft: { spec: plan.spec, binding } });
      return;
    }
    // Send the one design request to the model the user saw, even if a
    // concurrent settings change replaces the global default. A removed
    // model will be rejected. The resulting app still follows its own policy.
    if (!model.current) return;
    const selected = model.current.provider + "/" + model.current.id;
    void execute(signal => post<{ spec: Blueprint; usage: Usage }>("app.design", {
      request:prompt, binding:{...binding,model:selected},
    }, signal),
      ({ spec, usage }) => {
        toast(c("已生成草稿", "Draft ready") + " · " + usage.model);
        go({ view: "editor", draft: { spec, binding, from: "model" } });
      }, false);
  }
  return <div className={s.short}>
    <div className={home.compose}>
      <div className={s.row}>
        <Switcher<Mode> disabled={busy} label={c("创建方式","Creation mode")} value={mode} items={[
          ["outline",c("本地建表","Local table")],["design",c("AI 设计","Design with AI")],
        ]} onChange={next => { if (!busy) { select(next); setError(""); } }} />
        <span className={s.grow} />
        {!value && <Button small variant="plain" onClick={() => { change(example); area.current?.focus(); }}>
          {c("填入示例","Try example")}
        </Button>}
      </div>
      <textarea ref={area} rows={2} aria-label={local ? c("应用名和列名","App and column names") : c("描述要做的应用", "Describe your app")}
        readOnly={busy} placeholder={c("例如，","For example, ") + example} value={value} maxLength={14000}
        onChange={e => change(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }} />
      <div className={s.row}>
        <Button small variant="plain" icon="plus" onClick={blank} disabled={busy}>{c("空白应用", "Blank app")}</Button>
        {!busy && <><FromTable /><FillButton /><ImportApp /></>}
        <span className={s.grow} />
        {busy ? <Button icon="stop" onClick={cancel}>{c("停止生成", "Stop")}</Button> :
          <Button variant="primary" icon={local ? "arrowright" : "sparkles"} disabled={!ready} onClick={submit}
            title={local ? c("在本机创建可编辑的表单","Create an editable form on this device") : c("使用默认模型生成草稿", "Generate with the default model")}>
            {local ? c("预览表单","Preview form") : c("生成草稿", "Generate draft")}
          </Button>}
      </div>
    </div>
    {local ? plan?.spec ? <LocalFields spec={plan.spec} /> :
      <p className={s.meta} role="status">{plan?.error ?? c("用顿号或逗号分隔列名。只在本机处理，无需配置模型。",
        "Separate columns with commas. No model or account required.")}</p> :
      busy ? <span className={s.hint} role="status">{c("正在设计参数和步骤…", "Designing inputs and steps…")}</span> :
      <>
        <div className={s.row}>
          <span className={s.meta+" "+s.grow} role="status">
            {model.current ? <><strong data-studio-design-model={model.current.provider + "/" + model.current.id}>{model.current.providerName || model.current.provider} / {model.current.name || model.current.id}</strong>
              {" · "}{c("点击生成才会把描述发给默认模型。","Only Generate sends the description to your default model.")}</> :
              model.data || model.error ? c("暂无可用模型。可先用本地建表或模板，也可以去设置，回来后接着写。","No model available. Use a local table or template, or open settings and continue here.") :
              c("正在读取模型列表…","Reading model list…")}
          </span>
          <Button small variant="plain" icon="setting" onClick={() => settings("models")}>{c("模型设置", "Model settings")}</Button>
        </div>
        <Problem error={model.error || model.data?.modelError} retry={model.refresh} />
        <Problem error={error} />
      </>}
    {!!suggested.length && <div className={s.row}>
      <span className={s.meta}>{c("相关本地模板","Related local templates")}</span>
      {suggested.map(spec=><Button small key={spec.icon} onClick={()=>go({view:"editor",draft:{spec,binding,from:"template"}})}>
        {c("试用","Try ")}{spec.title}</Button>)}
    </div>}
  </div>;
}
