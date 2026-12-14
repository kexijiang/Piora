"use client";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import type { Entry, EntryPage, StudioApp, TableOrigin } from "@/lib/studio/types";
import { scopeParams, type EntryScope } from "@/lib/studio/insight-options";
import { entryCSV } from "@/lib/studio/export";
import { calculatedValues } from "@/lib/studio/template";
import { getStudio, localId, post, query } from "./client";
import { OfficeFile } from "./Office";
import { freshValues, useDownload, usePageState, useRequest, useStudio, useView } from "./state";
import { stamp } from "./labels";
import { Action, Button, Confirm, Empty, Heading, Loading, Notice, Pager, Problem, SearchBox, Switcher, s } from "./UI";
import { InputFields } from "./Forms";
import { EntryCalendar, type CalendarSelection } from "./EntryCalendar";
import { EntryImport } from "./EntryImport";
import { EntryBoard, UndoEntry } from "./EntryBoard";
import view from "./entries.module.css";

function Stats({ data }: { data: EntryPage }) {
  const { c, lang } = useStudio();
  const format = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: 4 });
  return <>
    {!!data.invalidTotals?.length && <Notice warning>
      {c("下列字段有历史值不是完整数字，已从合计和平均值中排除。","Non-numeric historical values were excluded from sums and averages.")}
      {" "}{data.invalidTotals.join(" · ")}
    </Notice>}
    <div className={view.insights}>
    <div className={s.short}>
      <span className={s.meta}>{c("记录数", "Entries")}</span><strong>{format(data.count)}</strong>
    </div>
    {data.totals.map(metric => <div key={metric.name} className={s.short}>
      <span className={s.meta}>{metric.name} · {c("合计", "Total")}</span>
      <div className={s.row}>
        <strong>{typeof metric.sum==="number" ? metric.sum.toLocaleString(lang,{maximumFractionDigits:15}) : metric.sum}</strong>
        <span className={s.meta}>{c("平均 ", "Average ")}{typeof metric.sum==="number" ? format(metric.sum/metric.count) : metric.mean}</span>
      </div>
    </div>)}
    {!!data.groups.length && <div className={s.short}>
      {data.groups.map(g => <div className={view.bar} key={g.label}>
        <span title={g.label} className={s.cut}>{g.label}</span>
        <div><i style={{ width: g.count / data.count * 100 + "%" }} /></div>
        <span>{format(g.count)}</span>
      </div>)}
    </div>}
  </div></>;
}
function TableLink({source,compact}:{source:TableOrigin;compact?:boolean}) {
  const {c,go}=useStudio();
  const label=c("查看原表 ","Open source table ")+source.table+" · "+c("数据行 ","Data row ")+source.row+
    (source.edited ? c(" · 已编辑"," · Edited") : "");
  const visit=()=>go({view:"run",id:source.runId,focus:source});
  return compact ? <Action icon="history" label={label} onClick={visit} /> :
    <Button small icon="history" onClick={visit}>{label}</Button>;
}
export function EntryForm({ app, row, initial, close, done }: {
  app: StudioApp; row?: Entry; initial?: Record<string,string>; close: () => void; done: () => void;
}) {
  const { c, toast, go } = useStudio();
  const [values, set] = useState(() => freshValues(app.spec, row?.values ?? initial));
  const [note, setNote] = useState(row?.note ?? "");
  const [requestKey] = useState(localId);
  const request = useRequest();
  const computed = app.spec.steps.flatMap(step => step.column ? [step.column] : []);
  const kept = Object.keys(row?.values ?? {}).filter(name => !Object.hasOwn(values, name) && !computed.includes(name));
  const calculated = (() => {
    try { return calculatedValues(app.spec,values); } catch { return undefined; }
  })();
  function save() {
    void request.execute(signal => post<Entry>("entry.save", {
      appId: app.id, appRevision: app.revision, id: row?.id, revision: row?.revision, values, note, requestKey,
    },signal), () => { toast(c("记录已保存", "Entry saved")); done(); });
  }
  return <form className={s.box + " " + s.stack} onSubmit={e => { e.preventDefault(); save(); }}>
    <Heading actions={<Action label={c("关闭", "Close")} icon="close" onClick={close} />}>
      {row ? c("编辑记录", "Edit entry") : c("直接添加记录", "Add entry")}
    </Heading>
    <p className={s.hint}>{c("这里只修改表格，不会运行应用步骤。已启用的记录变化规则仍会检测到修改。", "Edits the table without running this app. Active entry triggers can detect these changes.")}</p>
    <InputFields spec={app.spec} values={values} change={set} />
    {!!computed.length && <div className={s.shade}>
      <h3>{c("自动计算", "Calculated")}</h3>
      {computed.map(name => <div key={name}>{name} · {calculated?.[name] ?? "—"}</div>)}
    </div>}
    {!!kept.length && <div className={s.shade}>
      <h3>{c("保留的历史字段", "Preserved earlier fields")}</h3>
      {kept.map(key => <div key={key}>{key} · {row?.values[key]}</div>)}
    </div>}
    <label className={s.field}><span>{c("记录备注", "Entry note")}</span>
      <textarea aria-label={c("记录备注", "Entry note")} value={note} rows={4} maxLength={24000} onChange={e => setNote(e.target.value)} />
    </label>
    <Problem error={request.error} />
    <div className={s.row}>
      {row && <Confirm small variant="danger" icon="delete" prompt={c("删除这条记录？下次手动修改前可以撤销。", "Delete this entry? You can undo until the next manual change.")} disabled={request.busy}
        onConfirm={() => void request.execute(signal => post("entry.delete", { id: row.id, revision: row.revision, appId: app.id, appRevision:app.revision },signal), done)}>
        {c("删除记录", "Delete entry")}
      </Confirm>}
      {row?.fromTable && <TableLink source={row.fromTable} />}
      {row?.runId && <Button small icon="history" onClick={() => go({ view: "run", id: row.runId! })}>{c("查看任务", "Open task")}</Button>}
      <span className={s.grow} />
      <Button variant="plain" onClick={close}>{c("取消", "Cancel")}</Button>
      <Button type="submit" variant="primary" disabled={request.busy}>{c("保存记录", "Save entry")}</Button>
    </div>
  </form>;
}

function midnight(date:string, next=false) {
  if (!date) return;
  const local = new Date(date+"T00:00:00");
  if (next) local.setDate(local.getDate()+1);
  return local.getTime();
}
type EntryMode = "table" | "board" | "calendar";
type ChartScope = EntryScope & {snapshot:number};
export function Entries({ app, calendar, board, initialScope }: {
  app: StudioApp; calendar?:CalendarSelection; board?:boolean; initialScope?:ChartScope;
}) {
  const [scope,setScope] = usePageState<ChartScope | undefined>("entry-scope",initialScope);
  const { c, lang, go, state } = useStudio();
  const download = useDownload();
  const [text, setText] = usePageState("entries-query","");
  const q = useDeferredValue(text.trim().slice(0,250));
  const [page, setPage] = usePageState("entries-page",0);
  const [displayMode,display] = usePageState<EntryMode>("entries-mode",calendar ? "calendar" : board ? "board" : "table");
  const dates = app.spec.fields.filter(f=>f.kind==="date");
  const [viewDate,viewMonth] = usePageState<CalendarSelection>("entry-calendar",()=>calendar ?? {
    dateField:app.agenda?.date ?? dates[0]?.name ?? "",month:state.today.date.slice(0,7),
  });
  const [filter,setFilter] = usePageState("entry-filter",{group:"",choice:"",from:"",until:"",order:"updated"});
  const [importing,showImport] = useState(false);
  const [exporting,showExport] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const [editing, edit] = useState<Entry | "new">();
  const groups = app.spec.fields.filter(f => f.kind==="choice");
  const group = groups.find(f => f.name===filter.group) || groups[0];
  const choice = group?.choices?.includes(filter.choice) ? filter.choice : "";
  const mode = (!group && displayMode==="board") || (!dates.length && displayMode==="calendar") ? "table" : displayMode;
  const selection = mode==="calendar" ? {...viewDate,dateField:dates.find(f=>f.name===viewDate.dateField)?.name ?? dates[0].name} : undefined;
  const conditions = {
    ...scopeParams(scope),q,group:group?.name,choice,from:midnight(filter.from),until:midnight(filter.until,true),
    order:selection ? "calendar" : filter.order, ...selection,
  };
  const filtered = !!(scope || q || choice || filter.from || filter.until);
  const filterBy = (patch:Partial<typeof filter>) => { setFilter(prior=>({...prior,...patch}));setPage(0); };
  const { data, error, refresh } = useView<EntryPage>("entries", { id: app.id, offset: page * 100, ...conditions }, editing || importing ? 0 : app.agenda && state.phone === "active" ? 4000 : 15000);
  const exporter = useRequest();
  useEffect(() => {
    if (data && page > 0 && !data.rows.length) setPage(0);
  }, [data,page,setPage]);
  function startEdit(row:Entry|"new") {
    showImport(false);
    edit(row);
    top.current?.closest("main")?.scrollTo({top:0});
  }
  const columns = [...new Set([...app.spec.fields.map(f => f.name), ...app.spec.steps.flatMap(s => s.column ? [s.column] : []),
    ...data?.rows.flatMap(r => Object.keys(r.values)) ?? []])];
  function exportData(format: "csv" | "json") {
    void exporter.execute(async signal => {
      const rows: Entry[] = [];
      while (rows.length < data!.count) {
        const part = await getStudio<EntryPage>("entries", { id: app.id, offset: rows.length, snapshot: data!.snapshot, ...conditions }, signal);
        if (!part.rows.length || part.count !== data!.count) throw new Error("Changed elsewhere. Refresh and try again.");
        rows.push(...part.rows);
      }
      return rows;
    }, rows => {
      if (format === "json") download(app.spec.title + ".json", JSON.stringify(rows, null, 2), "application/json");
      else download(app.spec.title + ".csv", entryCSV(rows, app.spec.fields.map(f => f.name), {
        created: c("创建时间", "Created"), updated: c("更新时间", "Updated"), note: c("记录备注", "Entry note"),
      }), "text/csv");
    }, false);
  }
  return <div className={s.stack} ref={top}>
    {scope && <div className={s.shade+" "+s.row} data-entry-scope="">
      <div className={s.grow}>
        <strong>{c("来自统计","From insights")} · {scope.axis || c("创建日期","Date created")}</strong>
        <div className={s.hint}>{scope.start}{scope.start!==scope.end && " – "+scope.end}
          {scope.dimension && " · "+scope.dimension+" = "+(scope.member || c("未填写","Blank"))}</div>
        {data && data.snapshot!==scope.snapshot && <div className={s.meta}>{c("记录已变化。这里显示此范围内的最新数据。","Entries have changed. This view shows current matching entries.")}</div>}
      </div>
      <Button small variant="plain" onClick={()=>{setScope(undefined);setPage(0);}}>{c("移除统计范围","Remove range")}</Button>
    </div>}
    <div className={s.row}>
      {(group || dates.length>0) && <Switcher<EntryMode> label={c("显示记录","Entry view")} value={mode} items={[
        ["table",c("表格","Table")],
        ...(group ? [["board",c("看板","Board")] as const] : []),
        ...(dates.length ? [["calendar",c("日历","Calendar")] as const] : []),
      ]} onChange={next=>{display(next);setPage(0);showExport(false);}} />}
      <SearchBox value={text} onChange={v => { setText(v); setPage(0); }} placeholder={c("搜索记录和备注", "Search entries and notes")} />
      <Action icon="reload" label={c("刷新记录", "Reload entries")} onClick={refresh} />
      <Button icon="download" aria-expanded={exporting} disabled={!data?.count || text.trim()!==q || exporter.busy}
        onClick={() => showExport(!exporting)}>{c("导出表格", "Export table")}</Button>
      {!app.archived && !editing && !importing && <>
        <Button icon="list-check" data-batch-start="" disabled={!data?.count || text.trim()!==q || !!error}
          onClick={()=>data && go({view:"batch-new",source:app.id,revision:app.revision,conditions,
            snapshot:data.snapshot,count:data.count,page,filtered:filtered || !!selection})}>
          {c("批量运行","Run a batch")}
        </Button>
        <Button icon="import" onClick={()=>showImport(true)}>{c("导入记录","Import entries")}</Button>
        <Button variant="primary" icon="plus" onClick={() => startEdit("new")}>{c("添加记录", "Add entry")}</Button>
      </>}
    </div>
    <div className={s.row+" "+view.filters}>
      {groups.length>1 && <select value={group?.name} aria-label={c("分组依据","Group by")} onChange={e=>filterBy({group:e.target.value,choice:""})}>
        {groups.map(f=><option key={f.name} value={f.name}>{f.name}</option>)}
      </select>}
      {group && <select value={choice} aria-label={c("筛选","Filter")+" · "+group.name} onChange={e=>filterBy({choice:e.target.value})}>
        <option value="">{c("全部","All ")+group.name}</option>
        {group.choices?.map(option=><option key={option} value={option}>{option}</option>)}
      </select>}
      {!selection && <select value={filter.order} aria-label={c("排序","Sort")} onChange={e=>filterBy({order:e.target.value})}>
        <option value="updated">{c("最近更新","Last updated")}</option>
        <option value="new">{c("最近创建","Newest first")}</option>
        <option value="old">{c("最早创建","Oldest first")}</option>
      </select>}
      <details className={view.date}>
        <summary>{c("创建日期","Date created")}{filter.from || filter.until ? " · "+(filter.from||"…")+" – "+(filter.until||"…") : ""}</summary>
        <div className={s.row}>
          <input type="date" min="1970-01-02" max={filter.until || "9999-12-31"} value={filter.from} aria-label={c("起始日期","From")} onChange={e=>filterBy({from:e.target.value})} />
          <span>–</span>
          <input type="date" min={filter.from || "1970-01-02"} max="9999-12-31" value={filter.until} aria-label={c("结束日期","To")} onChange={e=>filterBy({until:e.target.value})} />
        </div>
      </details>
      {filtered && <Button small variant="plain" onClick={()=>{setText("");setScope(undefined);filterBy({from:"",until:"",choice:""});}}>{c("清空筛选","Clear filters")}</Button>}
    </div>
    <Problem error={error || exporter.error} retry={refresh} />
    {exporting && <div className={s.shade+" "+s.short} data-studio-table-files="">
      <Heading actions={<Action label={c("关闭导出","Close export")} icon="close" disabled={exporter.busy} onClick={()=>showExport(false)}/>}>
        {filtered || selection ? c("导出已筛选的记录","Export filtered entries") : c("导出全部记录","Export all entries")}
        {selection && " · "+(selection.day || selection.month)} · {data?.count ?? "…"}
      </Heading>
      <p className={s.hint}>{c("Excel 包含记录与汇总两个工作表。JSON 还会保留记录编号和时间。分享前请核对历史列和备注。",
        "Excel includes entries and totals. JSON also preserves entry IDs and timestamps. Check older columns and notes before sharing.")}</p>
      <div className={s.row}>
        {exporter.busy ? <Button onClick={exporter.cancel}>{c("停止导出", "Stop export")}</Button> : !!data?.count && text.trim()===q && <>
          <OfficeFile name={app.spec.title} label={c("Excel 工作簿","Excel workbook")}
            source={{format:"xlsx",id:app.id,revision:app.revision,snapshot:data.snapshot,count:data.count,params:query(conditions),language:lang}} />
          <Button icon="download" onClick={() => exportData("csv")}>{c("导出 CSV", "Export CSV")}</Button>
          <Button icon="download" onClick={() => exportData("json")}>JSON</Button>
        </>}
      </div>
    </div>}
    {importing && !app.archived && <EntryImport key={app.revision} app={app} close={()=>showImport(false)}
      done={()=>{showImport(false);setPage(0);refresh();}} />}
    {editing && !app.archived && <EntryForm key={editing === "new" ? "new" : editing.id} app={app}
      initial={selection?.day ? {[selection.dateField]:selection.day} : undefined}
      row={editing === "new" ? undefined : editing} close={() => edit(undefined)}
      done={() => { edit(undefined); refresh(); }} />}
    {data?.undo && !importing && !editing && <UndoEntry key={data.undo.key} app={app} change={data.undo} refresh={refresh} />}
    {selection ? <>
      <EntryCalendar app={app} selection={selection} dates={dates}
        select={value=>{viewMonth(value);setPage(0);showExport(false);}}
        data={data} failed={!!error} locked={!!editing || importing} refresh={refresh} edit={startEdit} />
      {data && data.count>0 && <>
        <Pager page={page} more={data.count > (page + 1) * 100} change={setPage} />
        <Stats data={data} />
        <p className={s.hint}>{c("汇总与导出范围","Totals and export")} · {selection.dateField} · {selection.day || selection.month}</p>
      </>}
    </> : !data ? !error && <Loading /> : !data.count ? <Empty icon="database" title={filtered ? c("未找到匹配的记录", "No results") : c("还没有记录", "No entries yet")}>
      {c("应用运行到「保存记录」时会自动写入，也可以手动添加。", "Use a save-entry step to add rows, or enter them manually.")}
    </Empty> : <>
      <Stats data={data} />
      {filtered && <p className={s.hint}>{c("汇总和导出仅包含符合筛选条件的记录。", "Totals and exports cover matching entries only.")}</p>}
      {group && mode==="board" ? <EntryBoard app={app} rows={data.rows} field={group} refresh={refresh} edit={startEdit}
        locked={!!editing || importing} /> :
      <div className={view.table} tabIndex={0} role="region" aria-label={c("应用记录表", "App entries")}>
        <table>
          <thead><tr><th>{c("更新时间", "Updated")}</th>
            {columns.map(name => <th key={name}>{name}</th>)}
            <th>{c("记录备注", "Entry note")}</th><th>{c("操作", "Actions")}</th>
          </tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id}>
            <td><time dateTime={new Date(row.updated).toISOString()}>{stamp(row.updated,lang)}</time></td>
            {columns.map(name => <td key={name}><Cell value={row.values[name]} /></td>)}
            <td><Cell value={row.note} /></td>
            <td><div className={s.line}>
              <Action label={c("查看记录详情","Entry details")} icon="external-link" disabled={!!editing || importing}
                onClick={()=>go({view:"entry",id:row.id,appId:app.id})}/>
              {!app.archived && <Action label={c("编辑记录", "Edit entry")} icon="edit" disabled={!!editing || importing} onClick={()=>startEdit(row)} />}
              {row.fromTable && <TableLink source={row.fromTable} compact />}
              {row.runId && <Action icon="history" label={c("查看任务", "Open task")} onClick={() => go({ view: "run", id: row.runId! })} />}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <Pager page={page} more={data.count > (page + 1) * 100} change={setPage} />
    </>}
  </div>;
}
function Cell({ value }: { value?: string }) {
  if (!value) return <span className={s.quiet}>—</span>;
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return <span className={view.day}>{value}</span>;
  return value.length > 130 || value.split("\n").length > 3 ?
    <details><summary className={s.cut}>{value.slice(0,65)}…</summary><pre>{value}</pre></details> : <pre>{value}</pre>;
}
