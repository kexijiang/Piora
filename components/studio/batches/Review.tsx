"use client";
import { Fragment, useEffect, useState } from "react";
import { skippedRow, type BatchAction, type BatchPage } from "@/lib/studio/batches/contracts";
import { needsAttention, terminal } from "@/lib/studio/types";
import { post } from "../client";
import { ExecutionInfo, uses } from "../Forms";
import { stamp, stateLabel } from "../labels";
import { OfficeFile } from "../Office";
import { useRequest, useStudio, useView } from "../state";
import { Action, Badge, Button, Choice, Confirm, Heading, Loading, Notice, Problem, Title, s } from "../UI";
import { rowLabel, Rows, Scope } from "./Verify";
import style from "./batch.module.css";

function ExportBatch({page,close}:{page:BatchPage;close:()=>void}) {
  const {c,lang}=useStudio();
  const [includeInputs,set]=useState(false);
  return <div className={s.shade+" "+s.stack} data-batch-export="">
    <Heading actions={<Action label={c("关闭导出","Close export")} icon="close" onClick={close}/>}>
      {c("批次结果和汇总","Results and totals")}
    </Heading>
    <p className={s.hint}>{c("包含任务状态、完成结果、用量和时间。结果可能引用输入原文，请在分享前核对。",
      "Includes status, completed results, tokens and time. Output can quote your inputs. Review it before sharing.")}</p>
    <div className={s.row}>
      <Choice checked={includeInputs} onChange={set}>{c("附上每条任务的输入列","Include input columns")}</Choice>
      <span className={s.grow}/>
      <OfficeFile label={c("Excel 工作簿","Excel workbook")} name={page.title+"-"+c("批次","Batch")+"-"+page.id.slice(0,6)}
        source={{format:"xlsx",id:page.id,revision:page.revision,language:lang,batch:true,includeInputs}}/>
    </div>
  </div>;
}

function Decisions({page,busy,act}:{page:BatchPage;busy:boolean;act:(op:BatchAction,tools?:boolean)=>void}) {
  const { c,go }=useStudio();
  const [grant,approve]=useState<number>();
  const allow=grant===page.revision;
  const active=page.next;
  if (!active) return null;
  const remaining=page.runs.filter(r=>!terminal(r.state)).length;
  const app=page.appVersion;
  const tools=uses(app.spec,"agent");
  const blocked=busy || page.archived || (tools && !allow);
  const position="#"+active.position;
  const notice=page.held ? c("等待核对","Needs review") : needsAttention(active.state) ? c("需要处理","Needs attention") : c("当前任务","Current task");
  return <section className={s.box+" "+s.stack} data-batch-controls={page.held ? "held" : active.state}>
    <Heading actions={<Button small onClick={()=>go({view:"run",id:active.id})}>
      {page.held ? c("查看输入","View inputs") : needsAttention(active.state) ? c("处理这条","Review task") : c("查看任务","Open task")}
    </Button>}>{notice} · {position}</Heading>
    {page.held && <Fragment key={page.revision}>
      <Rows values={page.inputs[page.runs.findIndex(r=>r.id===active.id)]}/>
      {page.archived ? <Notice warning>{c("处理应用已归档。请先恢复应用，或停止本批。","Restore the archived app to continue, or stop the batch.")}</Notice> :
        <>
          {page.changed && <Notice warning>{c("处理应用已修改。继续会使用批次创建时的版本，请核对原有步骤和权限。",
            "The app has changed. Continuing uses the original steps and permissions. Review them first.")}</Notice>}
          <details open={page.changed || undefined}><summary>{c("运行步骤与权限","Steps and permissions")} · v{page.version}</summary>
            <ExecutionInfo spec={app.spec} binding={app.binding} expanded/>
          </details>
          <Scope app={app} rules={page.automations}/>
          {tools && <Choice checked={allow} onChange={yes=>approve(yes ? page.revision : undefined)}>
            {c("授权本次放行的任务使用项目工具，沿用现有权限。","Allow project tools for this release under existing permissions.")}
          </Choice>}
          <div className={s.row}>
            <Button disabled={blocked} icon="play" variant="primary" onClick={()=>act("next",allow)}>
              {c("只运行下一条","Run next only")}
            </Button>
            {remaining>1 && <Confirm disabled={blocked} onConfirm={()=>act("all",allow)}
              prompt={c("后续不再逐条核对。遇到答复、审批或异常时，后面的记录仍会等待。",
                "Continue without checking each result. Questions, approvals or failures still block later rows.")}
              confirmText={c("依次运行","Run in order")}>
              {c("运行余下 ","Run remaining ")}{remaining}{c(" 条"," rows")}
            </Confirm>}
          </div>
        </>}
    </Fragment>}
    {!page.held && <p className={s.hint}>
      {needsAttention(active.state) ? c("请先进入这条任务处理。后面的记录会等待。","Review this task first. Later rows will wait.") :
        active.position===page.size ? c("正在处理最后一条。","Processing the last row.") :
        page.through===active.position ? c("这条结束后会等待你核对。","This row will finish before the next review.") :
        c("按顺序运行至第 ","Released through row ")+page.through+c(" 条。需要答复或出现异常时会停下。",". Questions or failures block later rows.")}
    </p>}
    <div className={s.row}>
      {page.canPause && <Button small icon="pause" disabled={busy} onClick={()=>act("hold")}>
        {c("暂停后续记录","Hold unstarted rows")}
      </Button>}
      <span className={s.grow}/>
      <Confirm small icon="stop" variant="danger" disabled={busy} onConfirm={()=>act("cancel")}
        prompt={c("停止所有未完成的任务？已产生的记录、外部改动和已触发的任务会保留。",
          "Stop all unfinished tasks? Existing entries, external changes and triggered work remain.")}>
        {c("停止整批","Stop batch")}
      </Confirm>
    </div>
  </section>;
}

function Progress({page}:{page:BatchPage}) {
  const { c }=useStudio();
  const skipped=page.runs.filter(skippedRow).length;
  return <div className={s.short}>
    <div className={s.row} role="status">
      <strong>{page.next ? page.held ? c("等待核对","For review") : stateLabel(page.next.state,c) :
        page.completed===page.size && !skipped ? c("全部完成","All done") : c("批次已结束","Batch finished")}</strong>
      <span className={s.grow}/>
      <span>{c("已完成 ","Completed ")}{page.completed} / {page.size}</span>
      {skipped>0 && <span className={s.hint}>{c("其中整条跳过 ","Skipped in full ")}{skipped}</span>}
      {page.cancelled>0 && <span className={s.hint}>{c("已停止 ","Stopped ")}{page.cancelled}</span>}
      {page.removed>0 && <span className={s.hint}>{c("已删除 ","Deleted ")}{page.removed}</span>}
    </div>
    <div className={style.track} aria-hidden>
      {Array.from({length:page.size},(_,i)=>{
        const run=page.runs.find(r=>r.batch?.position===i+1);
        const status=!run ? "removed" : skippedRow(run) ? "skipped" : page.held && page.next?.id===run.id ? "waiting" : run.state;
        return <span key={i} data-state={status}/>;
      })}
    </div>
  </div>;
}

function ReceiptRows({page}:{page:BatchPage}) {
  const { c,go }=useStudio();
  return <section className={s.stack}>
    <Heading>{c("逐条结果","Row results")}</Heading>
    <div className={style.rows}>
      {page.runs.map((run,i)=>{
        const origin=page.origins[i],values=page.inputs[i];
        const label=rowLabel(values);
        return <div className={style.detail} data-batch-item={origin.position} key={run.id}>
          <div className={s.line}>
            <span className={style.number}>{origin.position}</span>
            <span className={s.cut+" "+s.grow}>{label || run.title}</span>
            {run.state==="queued" && (page.held || page.next?.id!==run.id) ?
              <span className={s.hint}>{origin.position>page.through ? c("待放行","Held") : c("排队中","Queued")}</span> :
              <Badge status={skippedRow(run) ? "skipped" : run.state}/>}
            <Button small icon="chevron-right" variant="plain" onClick={()=>go({view:"run",id:run.id})}
              aria-label={c("打开第 ","Open task ")+origin.position+c(" 条任务","")}>{c("打开","Open")}</Button>
          </div>
          {(origin.changed || origin.unavailable) && <span className={s.meta}>{origin.changed ?
            c("原记录已修改，任务保留提交时的输入。","Source changed. This task keeps the submitted inputs.") :
            c("原记录已移除。","Source entry removed.")}</span>}
          {run.preview && <p className={s.hint}>{run.preview}</p>}
          <details><summary className={s.meta}>{c("提交的输入","Submitted inputs")}</summary><Rows values={values}/></details>
        </div>;
      })}
    </div>
  </section>;
}

export function BatchReview({id}:{id:string}) {
  const {c,go,refresh:sync,lang}=useStudio();
  const [exporting,show]=useState(false);
  const [interval,poll]=useState(0);
  const {data:page,error,refresh}=useView<BatchPage>("batch",{id},interval);
  const op=useRequest();
  const revision=page?.revision;
  const delay=!page?.next ? 0 : page.held || needsAttention(page.next.state) ? 6500 : 1800;
  useEffect(()=>{poll(delay);},[delay]);
  useEffect(()=>{if (revision) sync();},[revision,sync]);
  if (!page) return error ? <Problem error={error} retry={refresh}/> : <Loading/>;
  function act(operation:BatchAction,allowTools=false) {
    if (!page) return;
    void op.execute(signal=>post<BatchPage>("batch.control",{id,operation,revision:page.revision,head:page.next?.id,allowTools},signal),
      ()=>refresh());
  }
  const latest=page.sample;
  const previous=page.runs.find(r=>r.batch?.position===(page.next?.position ?? page.size+1)-1);
  const receipt=latest && page.runs.find(r=>r.batch?.position===latest.position);
  return <div className={s.section} data-studio-batch={page.id}>
    <Title icon={page.icon} title={page.title} subtitle={<>
      {c("运行批次","Batch")} · v{page.version} · {stamp(page.created,lang,true)}
      <div>{c("来源","From")} · {page.sourceTitle || c("应用已删除","Removed app")} · v{page.sourceRevision}</div>
    </>} actions={<>
      <Button small icon="download" aria-expanded={exporting} onClick={()=>show(!exporting)}>{c("导出批次","Export batch")}</Button>
      <Action icon="reload" label={c("刷新批次","Refresh batch")} onClick={refresh}/>
    </>}/>
    {exporting && <ExportBatch page={page} close={()=>show(false)}/>}
    <Problem error={error} retry={refresh}/>
    <Progress page={page}/>
    {receipt && latest && (page.held || !page.next) && <div className={s.shade+" "+s.short} data-batch-receipt="">
      <Heading actions={<Button small onClick={()=>go({view:"run",id:receipt.id})}>{c("查看完整结果","Full result")}</Button>}>
        {latest.position===1 ? c("第一条结果","Sample result") : c("最近完成","Last completed")+" · #"+latest.position}
      </Heading>
      {latest.output ? <pre className={style.result} tabIndex={0}>{latest.output}</pre> :
        <p className={s.hint}>{c("本步未输出文字，可查看执行过程。","No result text. Open the task for its execution details.")}</p>}
    </div>}
    <Problem error={op.error} retry={()=>{op.setError("");refresh();}}/>
    {(page.held || !page.next) && previous && skippedRow(previous) && <Notice warning>
      {c("第 ","Row ")}{previous.batch!.position}{c(" 条未满足任何步骤的条件，没有实际执行。"," did not match any step. No action was taken.")}
    </Notice>}
    {page.held && page.next && page.next.position>1 && (!previous || previous.state==="cancelled") && <Notice warning>
      {c("上一条已停止或已删除。继续前请核对任务记录。","The previous row stopped or was removed. Check its history before continuing.")}
    </Notice>}
    {page.next && <Decisions key={page.id} page={page} busy={op.busy} act={act}/>}
    <ReceiptRows page={page}/>
  </div>;
}
