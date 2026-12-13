"use client";

import { organizeWork } from "@/lib/studio/attention";
import type { RunSummary } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { usePageState, useStudio, useView } from "./state";
import { Action, Button, Empty, Heading, Loading, Pager, Problem, Title, s } from "./UI";
import { PendingBatches } from "./batches/List";
import { RunList, SessionRows } from "./Tasks";

export function HomeWork({work}:{work:ReturnType<typeof organizeWork>}) {
  const {c,state,go}=useStudio();
  const attention=state.today.attention+work.additional;
  const approvals=work.linked.slice(0,4);
  const chats=work.waiting.slice(0,4-approvals.length);
  const review=work.review.slice(0,4-approvals.length-chats.length);
  const running=work.running.slice(0,work.chats.length ? 3 : 4);
  const active=work.chats.slice(0,4-running.length);
  return <>
    {!!attention && <section className={s.short} data-home-attention="">
      <Heading actions={<Button small variant="plain" onClick={()=>go({view:"inbox"})}>
        {c("集中处理","Review queue")} <AliIcon name="chevron-right" size={13}/></Button>}>
        {c("等你处理","Needs you")} · {attention}
      </Heading>
      {!!approvals.length && <RunList list={approvals}/>}
      {!!chats.length && <SessionRows list={chats}/>}
      {!!review.length && <RunList list={review}/>}
      <PendingBatches limit={2}/>
    </section>}
    {!!(running.length || active.length) && <section className={s.short}>
      <Heading actions={<Button variant="plain" small onClick={()=>go({view:"tasks"})}>
        {c("全部任务","All tasks")} <AliIcon name="chevron-right" size={13}/></Button>}>
        {c("正在进行","In progress")}
      </Heading>
      {!!active.length && <SessionRows list={active}/>}
      {!!running.length && <RunList list={running}/>}
    </section>}
  </>;
}

/** No inline approval actions. Return to the original session to inspect
 * tool arguments, permissions and standing rules, then resume this visit. */
export function Inbox() {
  const {c,state,sessions,refresh:sync,go}=useStudio();
  const [page,select]=usePageState("inbox-page",0);
  const {data,error,refresh}=useView<RunSummary[]>("runs",{offset:page*60,filter:"review"},4000);
  const {waiting,linked}=organizeWork(sessions,state.open);
  const live=waiting.length+linked.length;
  const ready=data?.filter(item=>!linked.some(run=>run.id===item.id)) ?? [];
  return <div className={s.section} data-studio-inbox="">
    <Title title={c("集中处理","Review queue")}
      subtitle={c("工具审批和会话提问请回原对话处理。答复后可以从对话顶部返回这里。",
        "Review tool requests and chat questions in the original conversation. Use the toolbar there to return.")}
      actions={<Action icon="reload" label={c("刷新待处理","Refresh queue")} onClick={()=>{sync();refresh();}}/>}/>
    {!!live && <section className={s.short}>
      <Heading>{c("对话正在等待","Waiting in chat")} · {live}</Heading>
      {!!linked.length && <RunList list={linked}/>}
      {!!waiting.length && <SessionRows list={waiting}/>}
    </section>}
    <PendingBatches/>
    <section className={s.short}>
      <Problem error={error} retry={refresh}/>
      {!data && !error && <Loading/>}
      {!!ready.length && <>
        <Heading>{c("需要答复或恢复的应用任务","App runs to answer or recover")}</Heading>
        <p className={s.meta}>{c("先列等待答复的任务。同类中最早等待的排在前面。",
          "Replies come first. Within each state the oldest item comes first.")}</p>
        <RunList list={ready}/>
      </>}
      {data && !ready.length && !error && ((!live && !state.batchReview?.count) || page>0) && <Empty icon="list-check"
        title={page>0 ? c("本页已处理完","Nothing left on this page") : c("现在没有待处理事项","Nothing needs you right now")}
        action={page===0 && <Button small onClick={()=>go({view:"tasks"})}>{c("全部任务","All tasks")}</Button>}/>}
      <Pager page={page} more={data?.length===60} change={select}/>
    </section>
  </div>;
}
