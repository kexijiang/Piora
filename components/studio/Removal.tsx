"use client";

import { useState } from "react";
import type { Run, StudioApp, RemovalImpact } from "@/lib/studio/types";
import { post } from "./client";
import { forgetAppDrafts } from "./drafts";
import { useRequest, useStudio, useView } from "./state";
import { Button, Confirm, Heading, Loading, Notice, Problem, s } from "./UI";

export function RemoveRun({ run }: { run: Run }) {
  const { c, toast, reset } = useStudio();
  const op = useRequest();
  return <div className={s.short}>
    <Problem error={op.error} />
    <div className={s.row + " " + s.end}>
      <Confirm small variant="plain" icon="delete" disabled={op.busy}
        confirmText={c("永久删除", "Delete permanently")}
        prompt={c("永久删除本次输入、回答、引用摘录和步骤历史？保留其他任务中已传入的内容、表格、用量、原会话、文件和备份。",
          "Permanently delete this run’s inputs, replies, excerpts and step history? Inputs in other tasks, entries, usage totals, chats, files and backups remain.")}
        onConfirm={() => void op.execute(signal => post("run.remove",{ id:run.id,revision:run.revision },signal), () => {
          toast(c("已删除任务历史", "Run history deleted"));
          reset("tasks");
        })}>{c("删除本次历史","Delete this run")}</Confirm>
    </div>
  </div>;
}

export function RemoveApp({ app }: { app: StudioApp }) {
  const { c } = useStudio();
  const [open, show] = useState(false);
  if (!open) return <div className={s.row + " " + s.end}>
    <Button variant="plain" small icon="delete" onClick={() => show(true)}>{c("删除已归档应用", "Delete archived app")}</Button>
  </div>;
  return <Review key={app.id} app={app} cancel={() => show(false)} />;
}

function Review({ app, cancel }: { app: StudioApp; cancel: () => void }) {
  const { c, toast, reset, go } = useStudio();
  const [title, edit] = useState("");
  const op = useRequest();
  const { data, error, refresh } = useView<RemovalImpact>("removal",{id:app.id});
  const retry = () => { edit(""); op.setError(""); refresh(); };
  const matches = title === app.spec.title;
  return <section className={s.box + " " + s.stack} data-studio-removal="">
    <Heading actions={<Button small onClick={cancel} disabled={op.busy}>{c("取消","Cancel")}</Button>}>
      {c("核对永久删除范围","Review permanent deletion")}
    </Heading>
    <Problem error={error || op.error} retry={retry} />
    {!error && !data && <Loading />}
    {data && <>
      <div className={s.row}>
        <strong>{app.spec.title}</strong>
        <span>{c("版本","Versions")} · {data.versions}</span>
        <span>{c("记录","Entries")} · {data.entries}</span>
        <span>{c("任务","Runs")} · {data.tasks}</span>
        <span>{c("自动规则","Triggers")} · {data.rules}</span>
      </div>
      {!!data.watchers && <Notice warning>{c("其他应用中观察此表格的规则会暂停，数量为 ", "Triggers watching this table will be paused · ")}{data.watchers}</Notice>}
      {data.unfinished ? <Notice warning>
        {c("请先处理或停止未结束的任务。", "Finish or stop all open tasks first.")} · {data.unfinished}
        <Button small onClick={() => go({view:"app",id:app.id,tab:"history"})}>{c("查看任务历史","Open history")}</Button>
      </Notice> : <>
        <p className={s.hint}>{c("删除后无法撤销。资料库、原会话、项目文件、导出文件和已有备份会保留。用量统计会移除应用和任务链接。",
          "This cannot be undone. Library sources, chats, project files, exports and backups remain. Usage totals are kept without app or task links.")}</p>
        <label className={s.field}>
          <span>{c("输入应用全名确认","Type the full app name to confirm")}</span>
          <input value={title} autoComplete="off" onChange={event => edit(event.target.value)} disabled={op.busy} />
        </label>
        <div className={s.row + " " + s.end}>
          <Button variant="danger" icon="delete" disabled={!matches || op.busy || !!error || !!op.error} onClick={() => {
            void op.execute(signal => post("app.remove",{id:app.id,title,token:data.token},signal), () => {
              forgetAppDrafts(app.id);
              toast(c("应用和关联数据已删除", "App and associated data deleted"));
              reset("apps");
            });
          }}>{c("永久删除应用和数据","Delete app and data permanently")}</Button>
        </div>
      </>}
    </>}
  </section>;
}
