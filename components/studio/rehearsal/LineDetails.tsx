"use client";

import { useMemo, useState } from "react";
import type { Line, Trial } from "@/lib/studio/rehearsal/simulate";
import { layoutReport } from "@/lib/studio/report";
import type { Step } from "@/lib/studio/types";
import { modelStep } from "@/lib/studio/types";
import { resolveRole } from "@/lib/studio/roles";
import { Summary } from "../recent/Scope";
import { conditionLabel } from "../Condition";
import { Verification } from "../verification/Verification";
import { localError,stepLabel } from "../labels";
import { type Copy,useStudio } from "../state";
import { ReportBody } from "../ReportBody";
import { Switcher, s } from "../UI";
import t from "./trial.module.css";

function contextLabel(step:Step,c:Copy) {
  switch (step.kind) {
    case "check": return c("要检查的相对路径","File to check");
    case "search": return c("将查找的文字","Search query");
    case "harmony": return c("待核对的场景编号","Scenario ID");
    case "confirm": return c("需要你确认的问题","Question for you");
    case "calculate": return c("展开后的算式","Expanded formula");
    case "prompt": case "agent": return c("将交给模型的正文","Message for the model");
    default: return c("本步内容","Step text");
  }
}

function ModelInfo({line,trial}:{line:Line;trial:Trial}) {
  const {state,c}=useStudio();
  const step=trial.spec.steps[line.index];
  const binding=resolveRole(trial.binding,step);
  const assistant=binding.identity ?
    state.identities.find(person=>person.id===binding.identity)?.name ?? c("助手已不可用","Assistant unavailable"):
    c("通用助手","General assistant");
  const model=binding.model || {
    default:c("默认模型","Default model"),
    context:c("长文本优先","Long context"),
    economy:c("成本优先","Lower cost"),
  }[binding.strategy];
  return <div className={t.model}>
    <strong>{[step.role,assistant,model].filter(Boolean).join(" · ")}</strong>
    {!!line.fields.length && <p data-trial-fields="">{c("正文引用的表单项","Form fields used")} · {line.fields.join("、")}</p>}
    {!!line.examples.length && <p>{c("包含示例返回，来自步骤 ","Includes a sample from step ")}{line.examples.join(", ")}</p>}
    {line.event && <p>{c("使用触发内容","Includes the trigger text")}</p>}
    {binding.project && step.kind==="agent" && <p>{c("项目","Project")} · <bdi>{binding.project}</bdi></p>}
    <p className={s.hint}>{step.kind==="agent" ?
      c("正式运行会新建会话，加入应用和助手信息，工具调用沿用会话权限。这里仅展示展开的步骤正文。",
        "A live run starts a session with app and assistant context. Tools use session permissions. Only the expanded step text is shown.") :
      c("正式运行还会加入助手的指令和可用上下文。","A live run also adds the assistant’s instructions and available context.")}</p>
    <Verification commands={step.checks}/>
  </div>;
}

function PreviewOutput({step,output}:{step:Step;output:string}) {
  const {c}=useStudio();
  const [format,display]=useState<"preview"|"source">("preview");
  // Use the same passive renderer as a receipt, without table imports,
  // citations, or any of the actions for a real saved task.
  const report=useMemo(()=>step.kind==="report" ? layoutReport(output) : undefined,[step.kind,output]);
  return <div className={t.out}>
    <div className={s.row}>
      <h3 className={s.grow}>{step.column || c("预计输出","Preview output")}</h3>
      {report?.formatted && <Switcher label={c("阅读方式","Reading mode")} value={format}
        onChange={display} items={[["preview",c("排版","Preview")],["source",c("原文","Source")]]}/>}
    </div>
    {report?.formatted && format==="preview" ?
      <div data-trial-output=""><ReportBody report={report} cite={n=>"["+n+"]"} /></div> :
      <pre data-trial-output="">{output || "—"}</pre>}
  </div>;
}

export function LineDetails({trial,line}:{trial:Trial;line:Line}) {
  const {c}=useStudio();
  const {spec,binding}=trial;
  const step=spec.steps[line.index];
  const {status}=line;
  const simulated=step.kind==="text" || step.kind==="report" || line.row!==undefined;
  return <>
    <div className={s.short}>
      <div className={s.meta}>{stepLabel(step.kind,c)} · {line.index+1} / {spec.steps.length}</div>
      <h2>{step.title}</h2>
    </div>
    {line.condition && step.when && <div className={t.condition} data-trial-match={String(line.condition.matched)}>
      <strong>{line.condition.matched ? c("满足条件","Condition met"):c("不满足条件，将跳过","Condition not met. Skipped")}</strong>
      <p>{conditionLabel(spec,line.index,step.when,c)}</p>
      <details><summary>{c("用于判断的值","Value tested")}</summary>
        <pre>{line.condition.actual || c("（空）","(blank)")}</pre></details>
    </div>}
    {status==="budget" && <div className={s.warning}>
      {c("会在这一步暂停。请检查「连接与用量」中的模型步骤上限，正式运行时也可以手动追加。",
        "The app will pause here. Check the model step limit under Connections or extend it during a live run.")}
    </div>}
    {status==="error" && <div role="alert" className={s.problem}>{localError(line.error,c)}</div>}
    {line.history && <div className={s.warning} data-trial-history="">
      {binding.recent && c("这里只含推演中模拟写入的行。正式运行还会读到已有记录中选中的内容。",
        "Only simulated rows are shown. A live run also reads the selected values from saved entries.")}
      <Summary spec={spec} value={binding.recent}/>
    </div>}
    {line.input!==undefined && modelStep(step.kind) && <ModelInfo line={line} trial={trial}/>}
    {line.input!==undefined && step.kind==="search" && <div className={s.hint}>
      {c("正式运行的检索范围","Sources on a live run")} · {binding.sources.length || c("尚未选择","None selected")}
    </div>}
    {!simulated && line.input!==undefined && <div className={t.block}>
      <p>{contextLabel(step,c)}</p>
      <pre data-trial-instruction="">{line.input || "—"}</pre>
      {line.expected!==undefined && <>
        <p>{c("应包含","Must contain")}</p><pre>{line.expected || "—"}</pre>
      </>}
    </div>}
    {line.row ? <div className={s.short}>
      <h3>{c("预计写入的记录","Proposed record")}</h3>
      <dl className={t.row} data-trial-values="">
        {Object.entries(line.row.values).map(([label,value])=>
          <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}
        <div><dt>{c("记录备注","Note")}</dt><dd>{line.row.note || "—"}</dd></div>
      </dl>
    </div> : status==="calculated" && <PreviewOutput key={line.index} step={step} output={line.output ?? ""} />}
    {status==="example" && <div className={t.out}>
      <h3>{c("你填写的示例","Your sample")}</h3>
      <pre data-trial-example="">{line.output}</pre>
    </div>}
  </>;
}
