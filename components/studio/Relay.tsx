"use client";

import { useState } from "react";
import type { CompletionTrigger, RuleView, Run, StudioApp } from "@/lib/studio/types";
import { localReceiver, relayFields, shareableResult } from "@/lib/studio/relay-policy";
import { post } from "./client";
import { ExecutionInfo, uses } from "./Forms";
import { localError, stamp, stepLabel } from "./labels";
import { usePageState, useRequest, useStudio, type Copy } from "./state";
import { Button, Choice, Confirm, Heading, Notice, Problem, s } from "./UI";

export function RelaySettings({ app, trigger, change }: {
  app:StudioApp; trigger:CompletionTrigger; change:(value:CompletionTrigger)=>void;
}) {
  const { c, state, go } = useStudio();
  const possible = state.apps.filter(a=>!a.archived && a.id!==app.id && shareableResult(a.spec));
  const source = possible.find(a=>a.id===trigger.appId && a.revision===trigger.sourceRevision);
  const last = source?.spec.steps.at(-1);
  const fields = relayFields(app.spec);
  return <section className={s.shade+" "+s.stack} data-relay-settings="">
    <div className={s.pair}>
      <label className={s.field}>
        <span>{c("从哪个应用接收","Source app")}</span>
        <select required aria-label={c("从哪个应用接收","Source app")} value={source?.id || ""} onChange={e=>{
          const a=possible.find(item=>item.id===e.target.value);
          change({...trigger,appId:a?.id ?? "",sourceRevision:a?.revision ?? 0});
        }}>
          <option value="">{c("选择来源应用","Choose a source")}</option>
          {possible.map(a=><option value={a.id} key={a.id}>{a.spec.title} · v{a.revision}</option>)}
        </select>
      </label>
      <label className={s.field}>
        <span>{c("结果填入","Send result to")}</span>
        <select required aria-label={c("结果填入","Send result to")} value={fields.some(f=>f.name===trigger.field) ? trigger.field : ""}
          onChange={e=>change({...trigger,field:e.target.value})}>
          <option value="">{c("选择长文本参数","Select a paragraph input")}</option>
          {fields.map(f=><option key={f.name} value={f.name}>{f.name}</option>)}
        </select>
      </label>
    </div>
    {!fields.length && <Notice warning>{localError("relayFieldRequired",c)}
      <Button small onClick={()=>go({view:"editor",draft:app})}>{c("编辑接收应用","Edit destination")}</Button>
    </Notice>}
    {(!possible.length || !source && trigger.appId) && <Notice warning>
      {localError(trigger.appId ? "relaySourceChanged" : "relayOutputRequired",c)}
    </Notice>}
    {source && last && <details className={s.short}>
      <summary>{c("最后一步","Final step")} · {last.title} · {stepLabel(last.kind,c)}</summary>
      <pre>{last.text}</pre>
      {last.when && <p className={s.hint}>{c("最后一步有条件，跳过时不会传递前面的内容。","The final step is conditional. Nothing is forwarded if it is skipped.")}</p>}
    </details>}
    <label className={s.field}>
      <span>{c("接到结果后","On receipt")}</span>
      <select value={trigger.mode} aria-label={c("接到结果后","On receipt")} onChange={e=>change({...trigger,mode:e.target.value==="local" ? "local" : "review"})}>
        <option value="review">{c("每次先让我核对","Let me review every result")}</option>
        {localReceiver(app.spec) && <option value="local">{c("直接运行本地步骤","Run local steps automatically")}</option>}
      </select>
    </label>
    <p className={s.hint}>{localReceiver(app.spec)
      ? c("手机发起或答复过的来源任务仍需在电脑上核对。","Results started or answered on a phone always need review on the computer.")
      : c("涉及模型、工具、资料或其他交互时，每条结果都需要先核对。","Review is required before using models, tools, sources or other interactions.")}</p>
    <p className={s.meta}>{c("只接收启用后完成的非空末步结果，逐条排队。超过 12,000 字时保留原文，等你处理。暂停或重新启用会清空未接收的队列，已生成的任务保留。",
      "New, nonempty final outputs are queued in order. Anything over 12,000 characters waits for you. Pausing or re-enabling clears pending transfers. Existing tasks stay.")}</p>
  </section>;
}

export function RelayStatus({rule}:{rule:RuleView}) {
  const { c,go,state }=useStudio();
  const op=useRequest();
  const {trigger,pending,inFlight}=rule;
  if (trigger.kind!=="completed") return null;
  const source=state.apps.find(a=>a.id===trigger.appId);
  return <div className={s.short} data-relay-status="">
    <p className={s.hint}>{source?.spec.title ?? c("来源已移除","Missing source")} · v{trigger.sourceRevision} → {trigger.field}
      {" · "}{trigger.mode==="review" ? c("逐次核对","Review each") : c("自动运行本地步骤","Automatic local steps")}</p>
    {pending?.problem && <Notice warning>{localError(pending.problem,c)}</Notice>}
    {(inFlight || pending) && <div className={s.row}>
      {inFlight && <Button small icon="list-check" onClick={()=>go({view:"run",id:inFlight})}>{c("查看当前任务","Open current task")}</Button>}
      {pending && <>
        <span className={s.meta}>{c("排队中 ","Queued ")}{pending.count}</span>
        <Button small onClick={()=>go({view:"run",id:pending.runId})}>{c("查看下一条原文","Open next source")}</Button>
        <Confirm key={pending.runId} small variant="plain" disabled={op.busy} prompt={c("跳过这次传递？原任务会保留。","Skip this transfer? The source stays.")}
          onConfirm={()=>void op.execute(signal=>post("rule.skip",{id:rule.id,revision:rule.revision,runId:pending.runId},signal))}>
          {c("跳过此条","Skip this result")}
        </Confirm>
      </>}
    </div>}
    <Problem error={op.error} />
  </div>;
}

export function relayLabel(run:Run,c:Copy,lang:string) {
  const relay=run.relay;
  if (!relay) return "";
  const action=relay.reviewedAt ? c("已核对","Reviewed")+" · "+stamp(relay.reviewedAt,lang,true) :
    relay.mode==="local" ? c("本地自动接收","Automatic local handoff") : c("未经确认","Unapproved");
  return [run.event+" · v"+relay.sourceRevision+" → "+relay.field,action,
    relay.mobileInput && c("含手机输入","Includes phone input"),relay.edited && c("已修改","Edited")].filter(Boolean).join(" · ");
}

export function ReviewRelay({run,refresh}:{run:Run;refresh:()=>void}) {
  const { c }=useStudio();
  const {spec,binding}=run.app;
  const field=run.relay!.field;
  const original=run.inputs[field];
  const [text,set]=usePageState("review:"+run.id+":"+run.revision,original);
  const [ack,approve]=useState(false);
  const op=useRequest();
  const tools=uses(spec,"agent");
  function change(value:string) {
    set(value);
    approve(false);
  }
  function act(accept:boolean) {
    void op.execute(signal=>post("run.control",{
      id:run.id,revision:run.revision,operation:accept ? "approve" : "cancel",
      ...(accept ? {answer:text,allowTools:tools && ack} : {}),
    },signal),refresh);
  }
  return <section className={s.box+" "+s.stack} data-relay-review="">
    <Heading actions={<Button small variant="plain" disabled={op.busy || text===original} onClick={()=>change(original)}>{c("还原原文","Restore original")}</Button>}>
      {c("核对传入结果","Review incoming result")}
    </Heading>
    <p className={s.hint}>{run.event} · v{run.relay?.sourceRevision} → {spec.title} · {field}</p>
    {run.relay?.mobileInput && <Notice>{c("来源任务含有手机输入，请在电脑上核对后继续。","The source includes phone input. Review it here before continuing.")}</Notice>}
    <label className={s.field}>
      <span>{c("即将使用的文字","Text for this task")}</span>
      <textarea rows={7} value={text} disabled={op.busy} maxLength={12000} onChange={e=>change(e.target.value)} />
    </label>
    <p className={s.meta}>{text.length.toLocaleString()} / 12,000 · {c("编辑只影响这次任务。请检查敏感内容和不可信指令。","Edits affect only this task. Check for private content or untrusted instructions.")}</p>
    {Object.entries(run.inputs).filter(([key])=>key!==field).map(([key,value])=>
      <div className={s.short} key={key}><strong>{key}</strong><pre>{value || "—"}</pre></div>)}
    <ExecutionInfo spec={spec} binding={binding} values={{...run.inputs,[field]:text}} expanded />
    {tools && <Choice checked={ack} onChange={approve} disabled={op.busy}>
      {c("我已核对本次输入和步骤，允许启动智能体并使用项目工具。","I reviewed these inputs and steps and allow the agent to use project tools.")}
    </Choice>}
    <Problem error={op.error} retry={refresh} />
    <div className={s.row}>
      <Confirm variant="danger" disabled={op.busy} prompt={c("停止这次接力？原任务不会改变。","Stop this handoff? The source remains unchanged.")}
        onConfirm={()=>act(false)}>{c("停止任务","Stop task")}</Confirm>
      <span className={s.grow} />
      <Button variant="primary" disabled={!text.trim() || op.busy || tools && !ack} icon="play" onClick={()=>act(true)}>
        {c("确认并运行","Approve and run")}
      </Button>
    </div>
  </section>;
}
