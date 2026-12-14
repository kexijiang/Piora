"use client";

import { effects,pausedBySave,type Definition } from "@/lib/studio/versions/compare";
import type { RefObject } from "react";
import { AliIcon } from "../../AliIcon";
import v from "./versions.module.css";
import type { Rule, StudioApp } from "@/lib/studio/types";
import { useStudio } from "../state";
import { Notice,s } from "../UI";
import { Differences } from "./Differences";

export function savingImpact(app:StudioApp,checked:Definition|undefined,rules:Rule[]) {
  const paused=pausedBySave(app.id,rules);
  const impact=checked && effects(app,checked.spec);
  if (!paused.length && !impact?.agenda && !impact?.insight && !impact?.historical.length) return;
  return {paused,impact};
}
type Impact=ReturnType<typeof savingImpact>;
type Anchor=RefObject<HTMLDivElement | null>;

export function ImpactShortcut({value,target}:{value:NonNullable<Impact>;target:Anchor}) {
  const {c}=useStudio();
  const {paused,impact}=value;
  const summary=[
    paused.length>0 && c("将暂停 "+paused.length+" 条规则","Triggers paused "+paused.length),
    impact?.agenda && c("日程需重设","Reset agenda"),
    impact?.insight && c("统计需重设","Reset chart"),
    !!impact?.historical.length && c(impact.historical.length+" 列移出表单",impact.historical.length+" retired columns"),
  ].filter(Boolean).join(" · ");
  function reveal() {
    const node=target.current;
    if (!node) return;
    // The editor header sticks above this notice on desktop. The notice is
    // the first section below it, before the expandable list of changes.
    node.focus({preventScroll:true});
    node.closest("main")?.scrollTo({top:0,behavior:"instant"});
  }
  return <button type="button" className={v.shortcut} onClick={reveal} data-impact-link="">
    <AliIcon name="warning" size={14}/>
    <span>{summary}</span>
    <span>{c("查看影响","Review impact")}</span>
  </button>;
}

export function BeforeSave({app,checked,blocked,value,target}:{
  app:StudioApp;checked?:Definition;blocked:boolean;value:Impact;target:Anchor;
}) {
  const {c}=useStudio();
  const {paused,impact}=value ?? {paused:[]};
  return <div className={s.short} data-before-save="">
    {value &&
      <Notice warning>
        <div className={s.short+" "+v.impact} data-save-impact="" tabIndex={-1} ref={target}
          role="region" aria-label={c("保存影响","Save impact")}>
          <strong>{c("保存为新版本时","When saving a new version")}</strong>
          {!!paused.length && <p>
            {c("将暂停以下自动执行规则，核对后可重新启用。","These triggers will pause until reviewed and enabled again. ")}
            {paused.map(rule=>rule.name).join(" · ")}
          </p>}
          {impact?.agenda && <p>{c("日程用到的字段或完成条件已变，首页日程需要重新设置。",
            "The agenda fields or completion setting changed. Configure the Today view again.")}</p>}
          {impact?.insight && <p>{c("原统计视图的字段已变，统计设置和目标将重置。",
            "The saved chart no longer matches these fields. Chart and goal settings will reset.")}</p>}
          {!!impact?.historical.length && <p>{c("下列旧列保留在已有记录里，不会自动填入同义的新列。 ",
            "These columns stay in existing records. New columns with different names start empty. ")}
            {impact.historical.join(" · ")}</p>}
        </div>
      </Notice>}
    {checked && <Differences before={app} after={checked} left={c("当前 ","Current ")+"v"+app.revision}
      right={c("待保存草稿","Draft")} label={c("对比草稿","Compare draft")}/>}
    {!blocked && <details className={s.meta}>
      <summary>{c("已有任务、记录和手机共享会怎样？","What happens to existing work?")}</summary>
      <p>{c("保存新版本不会重跑已有任务或重写记录。上次手动改表的撤销操作将失效。未开始的批次项需要再核对，已共享此应用的手机需要重新配对。",
        "Existing runs and records remain intact. Table undo expires. Review pending batch items and pair again if this app was shared with a phone.")}</p>
      <p>{c("用「另存为」可以新建独立应用，原应用和规则保持不变。",
        "Use Save as new to keep the original app and its triggers unchanged.")}</p>
    </details>}
  </div>;
}
