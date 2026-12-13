"use client";

import type { StudioApp } from "@/lib/studio/types";
import { dimensionsOf, measuresOf, periodBounds, periods, validGoal, type InsightResult,
  type InsightSettings, type Period } from "@/lib/studio/insight-options";
import { figureText } from "@/lib/studio/insight-display";
import { civilDate } from "@/lib/studio/calendar";
import { post } from "./client";
import { usePageState, useRequest, useStudio, useView } from "./state";
import { Action, Button, Choice, Empty, Loading, Notice, Problem, s } from "./UI";
import { Charts, GoalMeter, periodLabel } from "./InsightChart";
import v from "./insight.module.css";

function defaults(app: StudioApp): InsightSettings {
  return app.insight ?? {
    period:"month", axis:"", measure:measuresOf(app.spec)[0] || "",
    dimension:app.spec.fields.find(f=>f.kind==="choice")?.name || "",
  };
}
type Edit = (value: Partial<InsightSettings>)=>void;
function Selectors({app,value,edit}:{app:StudioApp;value:InsightSettings;edit:Edit}) {
  const {c,state}=useStudio();
  const amounts=measuresOf(app.spec), groups=dimensionsOf(app.spec), dates=app.spec.fields.filter(f=>f.kind==="date");
  function choose(period:Period) {
    const current=periodBounds("month",state.today.date);
    edit({period,...(period==="custom" ? current : {start:undefined,end:undefined})});
  }
  return <div className={v.filters}>
    <label className={s.field}>
      <span>{c("统计指标","Measure")}</span>
      <select value={value.measure} onChange={e=>edit({measure:e.target.value,goal:undefined,onHome:false})}>
        <option value="">{c("记录数","Entry count")}</option>
        {amounts.map(name=><option value={name} key={name}>{name}</option>)}
      </select>
    </label>
    <label className={s.field}>
      <span>{c("日期依据","Date field")}</span>
      <select value={value.axis} onChange={e=>edit({axis:e.target.value})}>
        <option value="">{c("创建日期","Date created")}</option>
        {dates.map(f=><option value={f.name} key={f.name}>{f.name}</option>)}
      </select>
    </label>
    <label className={s.field}>
      <span>{c("统计周期","Period")}</span>
      <select value={value.period} onChange={e=>choose(e.target.value as Period)}>
        {periods.map(p=><option value={p} key={p}>{periodLabel(p,c)}</option>)}
      </select>
    </label>
    <label className={s.field}>
      <span>{c("分组字段","Break down by")}</span>
      <select value={value.dimension} onChange={e=>edit({dimension:e.target.value})}>
        <option value="">{c("不分组","No breakdown")}</option>
        {groups.map(f=><option value={f.name} key={f.name}>{f.name}</option>)}
      </select>
    </label>
    {value.period==="custom" && <>
      <label className={s.field}>
        <span>{c("从哪一天","Start")}</span>
        <input type="date" value={value.start || ""} max={value.end} min="0001-01-01" onChange={e=>edit({start:e.target.value})}/>
      </label>
      <label className={s.field}>
        <span>{c("到哪一天","End")}</span>
        <input type="date" value={value.end || ""} min={value.start} max="9999-12-31" onChange={e=>edit({end:e.target.value})}/>
      </label>
    </>}
  </div>;
}

function Result({app,data,value}:{app:StudioApp;data:InsightResult;value:InsightSettings}) {
  const {c,go,lang}=useStudio();
  const count=(n:number)=>n.toLocaleString(lang);
  const showGoal=!!value.goal && validGoal(value.goal,value.measure);
  const {measure,axis}=value;
  const metrics = [
    [measure ? measure+c("合计"," total") : c("记录数","Entries"),data.included || !measure ? figureText(data.amount) : "—"],
    ...(measure ? [[c("单条平均","Mean"), data.average ? figureText(data.average) : "—"],
      [c("有效数值 / 记录数","Numeric / rows"),count(data.included)+" / "+count(data.rows)]] : []),
    [c("有记录的天数","Days with entries"), count(data.activeDays)],
  ];
  return <div className={s.stack}>
    <div className={v.summary} data-insight-summary="">
      <div className={v.values}>{metrics.map(([title,value])=><div key={title}>
        <span className={s.meta}>{title}</span><strong>{value}</strong>
      </div>)}</div>
      {showGoal && <GoalMeter value={data} options={value} />}
    </div>
    <div className={s.short}>
      <p className={s.meta}>{axis || c("创建日期","Date created")} · {data.rows || value.period!=="all" ?
        data.start+" – "+data.end : periodLabel(value.period,c)}
        {!!data.undated && c("。另外有 "," · ") + count(data.undated)+c(" 条记录缺少有效日期，未计入。"," entries without a valid date excluded.")}
        {measure && data.included<data.rows && c(" 空值和非数值不计入合计与平均。"," Blanks and non-numeric values are excluded from totals and means.")}
      </p>
      {!!data.rows && <p className={s.meta}>{c("点柱形或分组查看对应记录，可继续筛选、编辑或导出。",
        "Choose a bar or group to filter, edit or export the matching entries.")}</p>}
    </div>
    {data.rows ? <Charts options={value} data={data} show={filter=>go({
      view:"app",id:app.id,tab:"entries",scope:{axis,start:data.start,end:data.end,snapshot:data.snapshot,...filter},
    })}/> : <Empty icon="database" title={c("这段时间还没有记录","No entries for this period")}>
      {c("可换一个日期依据或把统计周期改为全部日期。","Try a different date field or choose All dates.")}
    </Empty>}
  </div>;
}

export function Insights({app}:{app:StudioApp}) {
  const {c,state,toast}=useStudio();
  const key="insight-"+app.id+"-"+app.revision;
  const current=app.insightRevision ?? 0;
  const [draft,set]=usePageState(key,{revision:current,values:defaults(app),dirty:false});
  const stale=draft.dirty && current>draft.revision;
  const value=draft.dirty || draft.revision>current ? draft.values : defaults(app);
  const {period,axis,measure,dimension,start,end,goal}=value;
  const validRange=period!=="custom" || (!!start && !!end && civilDate(start) && civilDate(end) && start <= end);
  const valid=!goal || validGoal(goal,measure);
  const task=useRequest();
  const {data,error,refresh}=useView<InsightResult>(validRange ? "insight" : undefined,{
    id:app.id,revision:app.revision,today:state.today.date,period,axis,measure,dimension,start,end,
  });
  const edit: Edit=change=>{
    task.setError("");
    set({dirty:true,revision:draft.dirty ? draft.revision : Math.max(draft.revision,current),values:{...value,...change}});
  };
  function save(reset=false) {
    void task.execute(signal=>post<StudioApp>("insight.set",{
      appId:app.id,appRevision:app.revision,revision:Math.max(current,draft.revision),insight:reset ? null : value,
    },signal),result=>{
      set({dirty:false,values:defaults(result),revision:result.insightRevision!});
      toast(reset ? c("已恢复默认统计","Default view restored") : c("已保存统计视图","View saved"));
    });
  }
  return <div className={s.stack} data-studio-insights="">
    <fieldset disabled={task.busy} className={v.options}>
      <Selectors app={app} value={value} edit={edit}/>
      <div className={s.row}>
        <label className={v.target}>
          <span className={s.meta}>{c("周期目标","Target")}</span>
          <input inputMode={measure ? "decimal" : "numeric"} value={goal || ""} maxLength={22}
            placeholder={c("选填","Optional")} onChange={e=>edit({goal:e.target.value.trim() || undefined,
              ...(!e.target.value.trim() && {onHome:false})})} />
        </label>
        {goal && valid && <Choice checked={!!value.onHome} onChange={onHome=>edit({onHome})}>
          {c("在「今天」的常用应用里显示目标和进度","Show goal and progress in Today’s quick access")}
        </Choice>}
        <span className={s.grow}/>
        <Action label={c("刷新统计","Refresh insights")} icon="reload" onClick={refresh}/>
        {!app.archived && <>
          {!!app.insight && <Button small variant="plain" disabled={stale} onClick={()=>save(true)}>
            {c("恢复默认","Reset view")}</Button>}
          <Button small icon="save" disabled={!valid || !validRange || stale || !data || !!error ||
            (!draft.dirty && !!app.insight)} onClick={()=>save()}>
            {c("保存统计视图","Save view")}
          </Button>
        </>}
      </div>
    </fieldset>
    {!validRange && <Problem error="insightRange" />}
    {!valid && <Problem error="insightGoal" />}
    {stale && <Notice warning>{c("统计设置已在别处更改。","This view was changed elsewhere.")}
      <Button small onClick={()=>set({dirty:false,values:defaults(app),revision:current})}>{c("读取新设置","Load latest")}</Button>
    </Notice>}
    <Problem error={task.error}/>
    <Problem error={error} retry={refresh}/>
    {data ? <Result app={app} data={data} value={value}/> : validRange && !error && <Loading/>}
  </div>;
}
