"use client";

import { useDeferredValue, useEffect, useRef, useState } from "react";
import { runPassages } from "@/lib/studio/citations";
import { getActivityWait, type TaskRuntimeSnapshot } from "@/lib/task-status";
import { organizeWork } from "@/lib/studio/attention";
import { modelStep, needsAttention, terminal, type Attempt, type Control, type Proof, type Run, type RunDetail as Task, type RunSummary, type TableOrigin } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { post } from "./client";
import { useDownload, usePageState, useRequest, useStudio, useView } from "./state";
import { Quote } from "./Quote";
import { relayLabel, ReviewRelay } from "./Relay";
import { ContinueWith, RelatedTasks } from "./Handoff";
import { Review } from "./review/Review";
import { Verification } from "./verification/Verification";
import { modelDisclaimer } from "./verification/summary";
import { timeline } from "./verification/trace";
import { RunRecords } from "./find/Record";
import { RunMatch } from "./find/FoundText";
import type { Pointer } from "@/lib/studio/find/contracts";
import { CitedOutput } from "./CitedOutput";
import { ReportFiles } from "./Office";
import { RemoveRun } from "./Removal";
import { conditionLabel, ConditionLine } from "./Condition";
import { localError, money, origin, proofLabel, stamp, stepLabel, steps } from "./labels";
import { Action, Badge, Button, Confirm, CopyButton, Cost, Empty, Glyph, Heading, Loading, Notice, Pager, Problem, SearchBox, Switcher, Title, s } from "./UI";
import t from "./tasks.module.css";

function ActiveSessions() {
  const { c, sessions, state } = useStudio();
  const { waiting,chats } = organizeWork(sessions,state.open);
  const live = [...waiting,...chats];
  return !live.length ? null : <section className={s.short}>
    <Heading>{c("对话中的任务", "In chat")} · {live.length}</Heading>
    <SessionRows list={live}/>
  </section>;
}
export function SessionRows({list}: {list:TaskRuntimeSnapshot[]}) {
  const { c,openSession }=useStudio();
  return <div className={s.list}>{list.map(session => {
      const wait = getActivityWait(session);
      const label = wait ? wait.kind === "approval" ? c("等你审批", "Approval needed") : wait.kind === "input" ? c("等你回复", "Reply needed") : c("请处理会话","Check chat") :
        session.runtime === "idle" ? c("目标已暂停", "Goal paused") : session.runtime === "compacting" ? c("整理上下文", "Compacting") :
          session.runtime === "stopping" ? c("正在停止", "Stopping") : c("运行中", "Running");
      return <button type="button" className={s.click + " " + s.line} key={session.id} data-studio-chat={session.id} onClick={() => openSession(session.id)}>
        <AliIcon name="chat-bubble" size={17} />
        <span className={s.grow + " " + s.cut}>{session.title || c("对话任务", "Chat task")}</span>
        {!!session.runningSubagentCount && <span className={s.meta}>{session.runningSubagentCount}{c(" 个子智能体", " subagents")}</span>}
        <span className={s.badge} data-status={wait ? "waiting" : "running"}><i />{label}</span>
        <AliIcon name="arrowright" size={15} />
      </button>;
    })}</div>;
}

export function RunList({ list }: { list: RunSummary[] }) {
  const { c, lang, go, sessions } = useStudio();
  return <div className={s.list}>{list.map(run => {
    const session = run.state === "running" && run.agentSession && sessions.find(s => s.id === run.agentSession);
    const wait = session && getActivityWait(session);
    return <button type="button" key={run.id} data-studio-run={run.id} className={s.click + " " + t.task} onClick={() => go({ view: "run", id: run.id })}>
      <Glyph icon={run.icon} />
      <span className={s.grow + " " + s.short} style={{ gap: 2 }}>
        <strong className={s.cut}>{run.title}</strong>
        <span className={s.cut + " " + s.meta}>{run.batch ? c("批次 ","Batch ")+run.batch.position+"/"+run.batch.total : run.relay ? c("应用接力","Handoff") : origin(run.origin,c)} · {run.relay && run.preview ? run.preview : run.step || localError(run.preview,c) || (run.total+c(" 步"," steps"))}</span>
      </span>
      <div className={t.progress}><progress value={run.cursor} max={run.total} />{run.cursor}/{run.total}</div>
      {run.batchBlocked ? <span className={s.meta}>{c("等待轮到","In line")}</span> :
        run.reason==="relayReview" ? <span className={s.badge} data-status="waiting"><i />{c("待核对结果","Review result")}</span> :
        wait ? <span className={s.badge} data-status="waiting"><i />{wait.kind === "approval" ? c("等你审批", "Approval needed") : c("对话待处理", "Check chat")}</span> :
        <Badge status={run.state} />}
      <span className={s.meta + " " + t.time}>{stamp(run.updated,lang)}</span>
      <AliIcon name="chevron-right" size={14} />
    </button>;
  })}</div>;
}
type Match = "all" | "active" | "attention" | "completed" | "cancelled";
export function History({ appId, ruleId, parent }: { appId?: string; ruleId?: string; parent?: string }) {
  const { c } = useStudio();
  const scope = appId || ruleId || parent || "all";
  const [filter, set] = usePageState<Match>("filter:" + scope,"all");
  const [page, change] = usePageState("page:" + scope,0);
  const [text, search] = usePageState("q:" + scope,"");
  const [channel, choose] = usePageState("origin:" + scope,"");
  const q = useDeferredValue(text.trim());
  const { data, error, refresh } = useView<RunSummary[]>("runs", { id: appId, rule: ruleId, parent,
    origin:channel || undefined, q:q || undefined, offset: page * 60, filter }, q ? 0 : 5000);
  return <div className={s.stack}>
    <div className={s.row}>
      <SearchBox value={text} placeholder={c("搜索任务标题、输入或结果","Search title, inputs or results")}
        onChange={v => { search(v.slice(0,250)); change(0); }} />
      {!parent && !ruleId && <div style={{maxWidth:180}}>
        <select aria-label={c("任务来源","Task origin")} value={channel} onChange={e => { choose(e.target.value); change(0); }}>
          <option value="">{c("全部来源","All origins")}</option>
          {(["manual","trigger","mobile"] as const).map(key => <option key={key} value={key}>{origin(key,c)}</option>)}
        </select>
      </div>}
    </div>
    <div className={s.row}>
      <Switcher label={c("任务状态", "Task status")} items={[
        ["all",c("全部","All")],["attention",c("待处理","Review")],["active",c("进行中","Active")],
        ["completed",c("已完成","Done")],["cancelled",c("已停止","Stopped")],
      ]} value={filter} onChange={v => { set(v); change(0); }} />
      <span className={s.grow} />
      <Action label={c("刷新任务", "Refresh tasks")} icon="reload" onClick={refresh} />
    </div>
    <Problem error={error} retry={refresh} />
    {!data && !error && <Loading />}
    {data && (data.length ? <RunList list={data} /> : <Empty icon="list-check" title={c("暂无符合条件的任务", "No matching tasks")}>
      {c("应用手动运行、手机发起和自动执行的任务都可以在这里查看。", "Runs started here, on your phone or by a trigger appear in this list.")}
    </Empty>)}
    <Pager page={page} more={data?.length === 60} change={change} />
  </div>;
}
export function Tasks() {
  const { c, state, sessions, go } = useStudio();
  const attention=state.today.attention+organizeWork(sessions,state.open).additional;
  const [app, set] = usePageState("filter-app","");
  return <div className={s.section}>
    <Title title={c("任务", "Tasks")} actions={<>
      <Button icon="history" onClick={()=>go({view:"batches"})}>{c("运行批次","Batches")}</Button>
      {!!attention && <Button icon="list-check" onClick={()=>go({view:"inbox"})}>
      {c("集中处理","Review queue")} · {attention}
    </Button>}</>} subtitle={c("原会话处理工具授权，应用任务保留每一步的结果和依据。", "Handle tool approvals in chat. App runs keep results and evidence at each step.")} />
    <ActiveSessions />
    <section className={s.stack}>
      <Heading actions={<div style={{ maxWidth: 250 }}>
        <select aria-label={c("按应用筛选", "Filter by app")} value={app} onChange={e => set(e.target.value)}>
          <option value="">{c("全部应用", "All apps")}</option>
          {state.apps.map(a => <option key={a.id} value={a.id}>{a.spec.title}{a.archived ? c(" · 已归档", " · Archived") : ""}</option>)}
        </select>
      </div>}>{c("应用任务", "App runs")}</Heading>
      <History key={app} appId={app || undefined} />
    </section>
  </div>;
}

function ActionBox({ run, refresh }: { run: Task; refresh: () => void }) {
  const { c, openSession, sessions } = useStudio();
  const [answer, setAnswer] = usePageState("answer-"+run.id+"-"+run.cursor,"");
  const op = useRequest();
  const last = run.attempts.at(-1);
  const session = last?.sessionId && sessions.find(s => s.id === last.sessionId);
  const wait = session && getActivityWait(session);
  const active = run.state === "running" || run.state === "queued";
  const retryable = (run.state === "failed" || run.state === "interrupted") && run.reason !== "attemptLimit";
  function act(operation: Control) {
    void op.execute(signal => post<Run>("run.control", { operation, id: run.id, revision: run.revision,
      ...(operation === "answer" ? { answer } : {}) }, signal), () => {
      setAnswer("");
      refresh();
    });
  }
  return <div className={s.box + " " + s.stack} data-task-panel={run.state}>
    {run.state === "waiting" && <div className={s.short}>
      <h2>{run.app.spec.steps[run.cursor].title}</h2>
      <pre className={t.question}>{last?.output}</pre>
      <label className={s.field}>
        <span>{c("你的答复", "Your reply")}</span>
        <textarea aria-label={c("你的答复", "Your reply")} value={answer} rows={3} maxLength={4000} onChange={e => setAnswer(e.target.value)} />
      </label>
    </div>}
    {run.batchBlocked && <Notice>{c("这条记录按批次顺序等待。可打开批次查看前面的任务，或确认继续运行。",
      "Waiting for preceding tasks or your review. Open the batch to check progress.")}</Notice>}
    {active && !run.batchBlocked && <div className={s.short}>
      <h3>{run.pauseRequested ? c("将在当前步骤完成后暂停", "Pausing after this step") : run.app.spec.steps[run.cursor]?.title}</h3>
      {last?.sessionId && last.state === "running" && <div className={s.row}>
        <span className={s.hint}>{wait ? c("执行会话正在等你处理。请打开会话核对请求。", "The agent needs you. Check the request in its chat.") :
          c("智能体正在独立对话中工作，工具审批也在该会话内。", "The agent works in its own session. Review any tool permissions there.")}</span>
        <Button icon="chat-bubble" small onClick={() => openSession(last.sessionId!)}>{c("查看并接管", "Open session")}</Button>
      </div>}
    </div>}
    {(active || retryable || run.state==="paused") && <Verification commands={run.app.spec.steps[run.cursor]?.checks} />}
    {run.reason && <Notice warning>{localError(run.reason, c)}</Notice>}
    {retryable && <>
      <Problem error={last?.error || "interrupted"} />
      <p className={s.hint}>{c("重试只从当前步骤开始，已完成的步骤保持不变。", "Retry starts at this step. Earlier successful steps stay intact.")}</p>
    </>}
    <Problem error={op.error} retry={refresh} />
    <div className={s.row}>
      <Confirm variant="danger" icon="stop" disabled={op.busy} onConfirm={() => act("cancel")}
        prompt={run.batch ? c("仅停止这一条？已产生的改动会保留，后面已放行的任务会继续。","Stop this row only? Existing changes remain and released rows can continue.") :
          c("停止此任务？已产生的记录和外部改动会保留。", "Stop this task? Earlier entries and external changes will remain.")}>
        {c("停止任务", "Stop task")}
      </Confirm>
      <span className={s.grow} />
      {run.state === "waiting" && <Button variant="primary" icon="check" disabled={op.busy || !answer.trim()} onClick={() => act("answer")}>
        {c("提交并继续", "Submit and continue")}
      </Button>}
      {active && !run.batchBlocked && <Button disabled={op.busy || run.pauseRequested} icon="pause" onClick={() => act("pause")}>
        {run.state === "running" ? c("本步后暂停", "Pause after step") : c("暂停", "Pause")}
      </Button>}
      {run.state === "paused" && (run.reason === "budget" ?
        <Button disabled={op.busy} variant="primary" onClick={() => act("extend")}>{c("增加 1 步并继续", "Allow one more step")}</Button> :
        <Button disabled={op.busy} variant="primary" icon="play" onClick={() => act("resume")}>{c("继续任务", "Resume")}</Button>)}
      {retryable && (run.state === "interrupted" || run.app.spec.steps[run.cursor].kind === "agent" ?
        <Confirm variant="primary" icon="reload" disabled={op.busy} onConfirm={() => act("retry")}
          prompt={c("外部操作可能已执行。确认核对过原会话和结果，仍要重试？", "External actions may have run. Have you checked the session and results before retrying?")}>{c("重试本步", "Retry step")}</Confirm> :
        <Button variant="primary" icon="reload" disabled={op.busy} onClick={() => act("retry")}>{c("重试本步", "Retry step")}</Button>)}
    </div>
  </div>;
}

function Evidence({ proof }: { proof: Proof }) {
  const { c, lang, go } = useStudio();
  const source = proof.kind === "source" && proof.sourceId;
  return <div className={t.proof}>
    <span className={s.meta}>{proofLabel(proof.kind,c)} · {proof.at ? stamp(proof.at,lang) : "—"}</span>
    {source ? <Button small variant="plain" icon="file" onClick={() =>
      go({ view: "source", id: source, offset: Number(proof.detail), digest: proof.digest, length: proof.citation?.length })}>{proof.label}</Button> :
      <span>{localError(proof.label,c)}{proof.detail ? " · " + proof.detail : ""}</span>}
    {proof.digest && <code>SHA-256 · {proof.digest}</code>}
  </div>;
}
function AttemptView({ attempt, n, passages,commands }: { commands?:string[]; attempt: Attempt; n: number; passages: ReturnType<typeof runPassages> }) {
  const { c, lang, openSession } = useStudio();
  const confirmation = attempt.proofs.find(p => p.kind === "human" && p.label === "confirmed");
  return <div className={s.short + " " + t.attempt}>
    <div className={s.row}>
      <span className={s.meta}>#{n} · {stamp(attempt.started,lang,true)}
        {attempt.ended && " · " + ((attempt.ended - attempt.started) / 1000).toFixed(1) + " s"}
      </span>
      <Badge status={attempt.state} />
      <span className={s.grow} />
      {attempt.sessionId && <Button small icon="chat-bubble" onClick={() => openSession(attempt.sessionId!)}>{c("执行会话", "Agent session")}</Button>}
    </div>
    {attempt.error && <Problem error={attempt.error} />}
    <Verification commands={commands} attempt={attempt} />
    {confirmation && <div className={t.proof}>
      <strong>{c("确认时的问题", "Question reviewed")}</strong>
      <pre className={t.question}>{confirmation.detail}</pre>
      <span className={s.meta}>{c("你的答复", "Your reply")} · {stamp(confirmation.at ?? attempt.ended ?? attempt.started,lang,true)}</span>
    </div>}
    {!!commands?.length && !!attempt.output && <strong className={s.hint}>{modelDisclaimer(c)}</strong>}
    {!!attempt.output && <CitedOutput className={t.output} attempt={attempt} passages={passages} />}
    {attempt.usage && <Cost usage={attempt.usage} />}
    {attempt.proofs.map((proof,i) => proof !== confirmation && <Evidence key={i} proof={proof} />)}
    {attempt.commandId && <code>{c("会话请求编号", "Session request")} · {attempt.commandId}</code>}
    {!!attempt.output && <div className={s.row}><CopyButton text={attempt.output} /></div>}
  </div>;
}

export function RunDetail({ id,focus,found }: { id: string;focus?:TableOrigin;found?:Pointer }) {
  const download = useDownload();
  const reader = useRef<HTMLDivElement>(null);
  const { c, lang, go, refresh, state } = useStudio();
  const [settled, stop] = useState(false);
  const result = useView<Task>("run", { id }, settled ? 0 : 1600);
  const [allChildren,showChildren] = useState(false);
  const [exporting, showExport] = useState(false);
  const run = result.data;
  const status = run?.state;
  // A completed source is immutable but its links are live while receivers
  // run. Use the small overview to invalidate details only when links change.
  const handoffRevision = state.rules.filter(rule=>rule.trigger.kind==="completed" && rule.trigger.appId===run?.app.id)
    .map(rule=>[rule.id,rule.revision,rule.inFlight,state.runs.find(item=>item.id===rule.inFlight)?.revision].join(".")).join("/");
  const { refresh:readDetails } = result;
  const seen = useRef("");
  useEffect(()=>{
    if (settled && handoffRevision!==seen.current) readDetails();
    seen.current=handoffRevision;
  },[settled,handoffRevision,readDetails]);
  useEffect(() => {
    if (status && terminal(status)) stop(true);
    if (status && (terminal(status) || needsAttention(status))) refresh();
  }, [refresh,status,run?.revision]);
  if (!run) return result.error ? <Problem error={result.error} retry={result.refresh} /> : <Loading />;
  const current = state.apps.find(app => app.id === run.app.id);
  const spec = run.app.spec;
  const passages = runPassages(run.attempts);
  const last = run.attempts.findLast(a => a.state === "done");
  const skipped = run.attempts.filter(a => a.state === "skipped");
  const usage = run.attempts.flatMap(a => a.usage ? [a.usage] : []);
  const cost = usage.length && usage.every(u => u.cost) ? usage.reduce((a,u) => a + u.cost!,0) : undefined;
  const ai = run.attempts.filter(a => a.state !== "skipped" && modelStep(spec.steps[a.index].kind)).length;
  const evidence = run.attempts.flatMap(a => a.proofs);
  const checks = run.attempts.flatMap(a=>a.state==="done"?a.proofs:[]).filter(p => p.kind === "command" || p.kind === "device" && p.label === "scenarioPassed" || p.kind === "local" && p.label === "fileChecked");
  return <div className={s.section} data-run-state={run.state}>
    <Title icon={spec.icon} title={spec.title} subtitle={<div className={s.row}>
      {run.batchBlocked ? <span>{c("按顺序等待","In line")}</span> : <Badge status={run.reason==="relayReview" ? "waiting" : run.state} />}<span>v{run.app.revision} · {run.relay ? c("应用接力","Handoff") : origin(run.origin,c)} · {stamp(run.started,lang,true)}</span>
      <span>{run.cursor}/{spec.steps.length}{c(" 步", " steps")}</span>
      {!!skipped.length && <span>{c("跳过 ","Skipped ")}{skipped.length}</span>}
    </div>} actions={<>
      <Button small icon="download" onClick={() => download(spec.title + "-" + id.slice(0,8) + ".md", timeline(
        run,c,relayLabel(run,c,lang),index=>conditionLabel(spec,index,spec.steps[index].when!,c),
      ), "text/markdown")}>
        {c("导出过程", "Export trace")}
      </Button>
      {current && <Button small icon="layout" onClick={() => go({ view: "app", id: current.id })}>{c("打开应用", "Open app")}</Button>}
    </>} />
    <Problem error={result.error} retry={result.refresh} />
    <RunMatch run={run} found={found}/>
    {run.batch && <div className={s.shade+" "+s.row} data-task-batch="">
      <span className={s.grow}>{c("批次任务","In batch")} · {run.batch.position} / {run.batch.total}</span>
      <Button small icon="list-check" onClick={()=>go({view:"batch",id:run.batch!.id})}>{c("查看批次","Open batch")}</Button>
    </div>}
    {run.relay && run.reason!=="relayReview" && <div className={s.hint} data-relay-receipt="">{relayLabel(run,c,lang)}</div>}
    {run.reason==="relayReview" && run.relay ? <ReviewRelay run={run} refresh={result.refresh} /> :
      !terminal(run.state) && <ActionBox key={run.cursor} run={run} refresh={result.refresh} />}
    {run.state === "cancelled" && run.reason && <Notice warning>{localError(run.reason,c)}</Notice>}
    {run.state === "completed" && !last && <Notice>{c("所有步骤的条件均未满足，本次没有执行操作。","No conditions matched. No actions ran.")}</Notice>}
    {run.state === "completed" && last && <section className={s.box + " " + s.stack}>
      {!last.output && <Heading>{c("本次结果", "Result")}</Heading>}
      {last.output ? <CitedOutput attempt={last} className={s.prose} reader={reader} passages={passages}
        tableSource={{title:spec.title,runId:run.id,revision:run.revision}} focus={focus} /> :
        <pre className={s.prose}>{last.proofs.some(p => p.label === "entry") ?
          c("记录已写入应用表格。", "Entry saved to the app table.") : c("此步骤没有输出文字。","This step has no text output.")}</pre>}
      <div className={s.row}>
        {last.output && <>
          <CopyButton text={last.output} />
          <ContinueWith title={spec.title} text={last.output} reader={reader} source={{runId:run.id,revision:run.revision}}
            fromApp={{appId:run.app.id,sourceRevision:run.app.revision}} />
          <Quote title={spec.title + " · v" + run.app.revision} text={last.output} reader={reader} />
          <Button small icon="download" aria-expanded={exporting} onClick={() => showExport(!exporting)}>{c("导出结果", "Export result")}</Button>
          <Button small icon="database" onClick={() => go({ view: "add-source", seed: { title: spec.title, text: last.output } })}>{c("存入资料库", "Save to library")}</Button>
        </>}
        {current && evidence.some(p => p.label === "entry") && <Button small icon="list-check" onClick={() => go({ view: "app", id: current.id, tab: "entries" })}>{c("查看记录", "View entries")}</Button>}
      </div>
      {exporting && <ReportFiles run={run} attempt={last} passages={passages} close={() => showExport(false)} />}
    </section>}
    <Review key={[run.id,run.revision,current?.revision,current?.archived,current?.shareEpoch].join(":")} run={run}/>
    <RunRecords run={run}/>
    <RelatedTasks run={run} showAll={() => showChildren(!allChildren)} />
    {allChildren && run.moreChildren && <History parent={run.id} />}
    <div className={s.short}>
      {(ai > 0 || !!checks.length) && <Notice>
        {ai > 0 && <div className={s.row}>
          <span>{c("已使用模型步骤 ", "Model steps ")}{ai}/{run.app.binding.budget + (run.extraBudget ?? 0)} · {usage.some(u=>u.tokens) ? usage.reduce((a,u) => a + u.tokens,0).toLocaleString(lang)+" tokens" : c("用量未知","Usage unavailable")} · {c("估算费用 ", "Estimate ")}{money(cost)}</span>
          {current && <Button small variant="plain" onClick={()=>go({view:"usage",appId:current.id})}>{c("应用用量","App usage")}</Button>}
        </div>}
        {checks.length ? c("可核对的程序或设备检查（已完成步骤）", "Checks in completed steps") + " · " + [...new Set(checks.map(p => localError(p.label,c)))].join(" / ") :
          c("已完成的步骤中未记录独立的程序或设备检查。模型结论仍需核对。", "No independent checks in completed steps. Review model conclusions.")}
        {spec.steps.map((step,i)=>step.checks?.length && run.attempts.some(a=>a.index===i && a.state==="done") ?
          <Verification key={i} commands={step.checks} attempt={run.attempts.findLast(a=>a.index===i && a.state==="done")} /> : null)}
      </Notice>}
      <details className={s.shade}>
        <summary>{c("本次输入和运行版本", "Inputs and run version")} · v{run.app.revision}</summary>
        <div className={s.short}>
          {Object.entries(run.inputs).map(([name,value]) => <div key={name}><strong>{name}</strong><pre>{value || "—"}</pre></div>)}
          {run.event && <p>{c("触发内容", "Event")} · {run.event}</p>}
          {run.app.binding.project && <p>{c("项目", "Project")} · {run.app.binding.project}</p>}
          <code>{run.id}</code>
        </div>
      </details>
    </div>
    <section className={s.stack}>
      <Heading actions={current && !current.archived && terminal(run.state) && <Button small variant="plain" icon="reload"
        onClick={() => go({ view: "app", id: current.id, inputs: run.inputs })}>{c("用原输入再运行", "Reuse inputs")} · v{current.revision}</Button>}>
        {c("过程与依据", "Steps and evidence")}
      </Heading>
      <div className={t.timeline}>{spec.steps.map((step,i) => {
        const attempts = run.attempts.filter(a => a.index === i);
        const latest = attempts.at(-1);
        return <details className={t.step} key={i} data-attempt-state={latest?.state} open={!!latest && !["done","skipped"].includes(latest.state)}>
          <summary>
            <span className={s.line}>
              <span className={t.dot} data-done={latest?.state === "done"}>{latest?.state === "done" ? <AliIcon name="check" size={14} /> : i + 1}</span>
              <span className={s.grow}><strong>{step.title}</strong> <span className={s.meta}>{stepLabel(step.kind,c)}{step.role && " · "+step.role}</span></span>
              {latest ? <Badge status={latest.state} /> : <span className={s.meta}>{c("未执行", "Not run")}</span>}
              <AliIcon name="chevron-down" size={14} />
            </span>
          </summary>
          <div className={s.short + " " + t.inside}>
            {step.when && <ConditionLine spec={spec} index={i} />}
            <div className={s.hint}><AliIcon name={steps[step.kind][0]} size={14} /> {step.text}
              {step.contains && <div>{c("检查文字", "Match")} · {step.contains}</div>}
            </div>
            {latest?.state === "skipped" && <span className={s.meta}>{c("条件未满足，此步未执行。", "Condition did not match. This step did not run.")}</span>}
            {!latest && <Verification commands={step.checks} />}
            {attempts.map((a,j) => <AttemptView key={j} commands={step.checks} attempt={a} n={j + 1} passages={passages} />)}
          </div>
        </details>;
      })}</div>
    </section>
    {terminal(run.state) && <RemoveRun run={run} />}
  </div>;
}
