"use client";

import { useMemo } from "react";
import {
  inspectDefinition, visibleDefinition, type Capability, type Location, type Signal,
} from "@/lib/studio/sharing/definition";
import type { Blueprint } from "@/lib/studio/types";
import { parseSpec } from "@/lib/studio/validation";
import { useStudio, type Copy } from "../state";
import { Notice, s } from "../UI";
import style from "./share.module.css";

type Review = ReturnType<typeof inspectDefinition>;

function describe(c: Copy, effect: Capability) {
  switch (effect) {
    case "agent": return c("开启智能体会话，可能调用工具", "Agent session with potential tool use");
    case "checks": return c("要求命令执行证据", "Command checks");
    case "prompt": return c("向模型提交正文", "Model requests");
    case "search": return c("检索关联的资料", "Source search");
    case "check": return c("检查项目文件", "Project file checks");
    case "harmony": return c("核对鸿蒙记录", "Harmony records");
    case "record": return c("写入应用记录", "Entry creation");
    case "rows": return c("引用最近记录，需在本机选列", "Recent entries if columns are granted locally");
  }
}

function label(c: Copy, signal: Signal) {
  switch (signal) {
    case "contact": return c("联系方式", "Contact details");
    case "link": return c("链接", "Link");
    case "path": return c("本机路径", "Local path");
    case "key": return c("口令或密钥", "Password or key");
    case "direction": return c("不可见字符", "Invisible characters");
  }
}

function location(c: Copy, { area, index }: Location) {
  return area === "title" ? c("名称或说明", "Name or description")
    : (area === "field" ? c("参数 ", "Input ") : c("步骤 ", "Step ")) + (index + 1);
}

export function ReviewFile({ review, content, imported }: {
  review: Review; content: string; imported?: boolean;
}) {
  const { c } = useStudio();
  const separator = c("、", ", ");
  const title = imported ? c("查看当前草稿的表单和步骤", "View current fields and steps")
    : c("查看文件全文", "View exact file contents");
  return <div className={s.short} data-definition-review="">
    <div className={s.hint}>
      {c("保留默认值 ", "Defaults ")}{review.defaults} · {c("填写提示 ", "Hints ")}{review.hints}
      {!!review.effects.length && <p>{c("正式运行可能涉及", "Possible effects on run")} · {review.effects.map(effect => describe(c, effect)).join(separator)}</p>}
    </div>
    {!!review.alerts.length && <Notice warning>
      <strong>{c("请检查这些位置", "Check these locations")}</strong>
      <ul className={style.findings} tabIndex={0} aria-label={c("需要核对的位置", "Locations to check")} data-sharing-hints="">
        {review.alerts.map(item => <li key={item.area + item.index}>
          {location(c, item)} · {item.signals.map(code => label(c, code)).join(separator)}
        </li>)}
      </ul>
      <p>{c("仅按常见格式提示。不可见的方向控制符会用转义形式显示，导入后仍保留。",
        "Only common patterns are flagged. Invisible direction controls are escaped here and retained on import.")}</p>
    </Notice>}
    <details className={style.raw}>
      <summary>{title}</summary>
      <pre className={s.mono} data-definition-content="" tabIndex={0} role="region" aria-label={title} dir="ltr">{content}</pre>
    </details>
  </div>;
}

export function ImportReview({ spec, copied }: { spec: Blueprint; copied: boolean }) {
  const { c } = useStudio();
  const data = useMemo(() => {
    try {
      const normalized = parseSpec(spec);
      return { review: inspectDefinition(normalized), content: visibleDefinition(normalized) };
    } catch { return undefined; } // A partially edited field can temporarily invalidate the draft.
  }, [spec]);
  return <div className={s.short}>
    {copied ? <Notice>{c("正在修改独立副本。保存会新建应用，原有项目、资料和自动规则不会带入。", "Editing a separate copy. Saving creates a new app without the original project, sources or triggers.")}</Notice>
      : <Notice warning>{c("导入只包含表单和步骤，请逐项核对工具调用与默认值。原有权限和数据不会随文件导入。",
      "Review all steps and defaults in this imported draft. No permissions or history were imported.")}</Notice>}
    {data && <ReviewFile review={data.review} content={data.content} imported />}
  </div>;
}
