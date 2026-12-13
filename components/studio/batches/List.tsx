"use client";
import type { BatchHeader } from "@/lib/studio/batches/contracts";
import { AliIcon } from "../../AliIcon";
import { stamp,stateLabel } from "../labels";
import { useStudio,useView,usePageState } from "../state";
import { Button, Empty, Glyph, Heading, Loading, Pager, Problem, Switcher, Title, s } from "../UI";

export function BatchRows({list}:{list:BatchHeader[]}) {
  const {c,go,lang}=useStudio();
  return <div className={s.list}>
    {list.map(item=>
      <button type="button" key={item.id} className={s.click+" "+s.line} data-batch-row={item.id}
        onClick={()=>go({view:"batch",id:item.id})}>
        <Glyph icon={item.icon}/>
        <span className={s.grow+" "+s.short} style={{gap:2}}>
          <strong className={s.cut}>{item.title}</strong>
          <span className={s.meta}>{stamp(item.created,lang)} · {c("已完成 ","Done ")}{item.completed}/{item.size}</span>
        </span>
        <span className={s.badge} data-status={item.held ? "waiting" : item.next?.state}>
          <i/>{item.held ? c("待核对批次","Review batch") :
            item.next ? stateLabel(item.next.state,c) : c("已结束","Finished")}
        </span>
        <AliIcon name="chevron-right" size={14}/>
      </button>
    )}
  </div>;
}

export function PendingBatches({limit=4}:{limit?:number}) {
  const {state,c,go}=useStudio();
  const review=state.batchReview;
  if (!review?.count) return null;
  return <section className={s.short} data-waiting-batches="">
    <Heading actions={review.count>limit && <Button variant="plain" small onClick={()=>go({view:"batches",held:true})}>
      {c("查看全部","View all")}
    </Button>}>{c("待核对批次","Batches to review")} · {review.count}</Heading>
    <BatchRows list={review.recent.slice(0,limit)}/>
  </section>;
}

export function BatchHistory({held=false}:{held?:boolean}) {
  const { c,go }=useStudio();
  const [filter,set]=usePageState<"all"|"review">("batch-filter",held ? "review" : "all");
  const [page,move]=usePageState("batch-page",0);
  const {data,error,refresh}=useView<BatchHeader[]>("batches",{held:filter==="review" ? 1 : 0,offset:page*24},5000);
  return <div className={s.section} data-batch-history="">
    <Title title={c("运行批次","Batches")} subtitle={c("在应用的记录页勾选多条记录，让一个应用按顺序处理。","Select records from an app table to process them in order.")}/>
    <Switcher<"all"|"review"> label={c("筛选批次","Filter batches")} value={filter}
      items={[["all",c("全部","All")],["review",c("待核对","For review")]]} onChange={v=>{move(0);set(v);}}/>
    <Problem error={error} retry={refresh}/>
    {!data && !error && <Loading/>}
    {!!data?.length && <BatchRows list={data}/>}
    {!error && data && !data.length && <Empty icon="list-check"
      title={page ? c("本页没有更多批次","No more on this page") : filter==="all" ? c("还没有运行批次","No batches yet") : c("没有待核对的批次","No batches to review")}
      action={!page && <Button small onClick={()=>go({view:"apps"})}>{c("前往应用","Open apps")}</Button>}/>}
    <Pager page={page} more={data?.length===24} change={move}/>
  </div>;
}
