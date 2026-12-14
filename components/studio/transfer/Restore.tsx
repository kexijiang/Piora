"use client";

import { useId, useRef, useState } from "react";
import type { CopyPreview, RestoreReport } from "@/lib/studio/transfer/contracts";
import { acceptablePassword, maxFileBytes, transferFile, unlockTransfer } from "@/lib/studio/transfer/envelope";
import { localId, post } from "../client";
import { useStudio } from "../state";
import { Button, Heading, Notice, Problem, s } from "../UI";
import { Password } from "./Common";
import { Review } from "./Review";
import type { TransferRequest } from "./TransferPage";

export interface Decoded {
  preview:CopyPreview;
  copy:unknown;
  requestKey:string;
}

function OpenFile({request,opened}:{request:TransferRequest;opened:(next:Decoded)=>void}) {
  const {c}=useStudio();
  const id=useId();
  const password=useRef<HTMLInputElement>(null);
  const [file,setFile]=useState<File>();
  function select(value?:File) {
    if (password.current) password.current.value="";
    request.setError("");
    if (value && (!value.name.toLowerCase().endsWith("."+transferFile) || !value.size || value.size>maxFileBytes)) {
      setFile(undefined);
      request.setError(value.size>maxFileBytes?"copySize":"copyFile");
    } else setFile(value);
  }
  function unlock() {
    if (!file) return;
    const value=password.current?.value ?? "";
    if (!acceptablePassword(value)) {
      request.setError("copyPassword");
      return password.current?.focus();
    }
    if (password.current) password.current.value="";
    void request.execute(async signal=>{
      const contents=await file.text();
      signal.throwIfAborted();
      const copy=await unlockTransfer(contents,value);
      signal.throwIfAborted();
      const preview=await post<CopyPreview>("copy.preview",{copy},signal);
      return {preview,copy,requestKey:localId()};
    },opened,false);
  }
  return <div className={s.split}>
    <div className={s.box+" "+s.stack}>
      <Heading>{c("打开备份文件","Open a backup file")}</Heading>
      <label className={s.field} htmlFor={id}>
        {c("选择本地文件","Choose local file")} · .{transferFile}
        <input id={id} type="file" accept={"."+transferFile} disabled={request.busy}
          onChange={e=>select(e.target.files?.[0])} />
      </label>
      <Password input={password} unlock disabled={request.busy} onChange={()=>request.setError("")} />
      <Problem error={request.error} />
      <div className={s.row}>
        <Button variant="primary" disabled={!file || request.busy} onClick={unlock}>
          {request.busy?c("正在核对…","Checking…"):c("解密并预览","Unlock and preview")}
        </Button>
      </div>
    </div>
    <div className={s.stack}>
      <p>{c("密码只用于本机解密。预览不会导入数据，选好内容后再决定是否恢复。",
        "The password is used only for local decryption. Preview the file, then choose what to restore.")}</p>
      <Notice>{c("只打开你信任的文件。新副本会放到「我的应用 → 已归档」，不会自动执行。",
        "Open files you trust. New copies appear in My apps → Archived and will not run automatically.")}</Notice>
    </div>
  </div>;
}

function Result({report,reset}:{report:RestoreReport;reset:()=>void}) {
  const {c,state,go,refresh,lang}=useStudio();
  return <div className={s.stack}>
    <div className={s.shade+" "+s.stack} role="status">
      <h2>{report.recovered?c("已找回上次的恢复结果","Previous restore recovered"):c("副本已归档","Copies archived")}</h2>
      <div>{report.ids.length}{c(" 个应用"," apps")} · {report.rows.toLocaleString(lang)}{c(" 条记录"," entries")}
        {" · "}{report.notes}{c(" 份笔记"," notes")}</div>
      <p className={s.hint}>{c("可以先查看记录与版本。需要使用时再点「恢复应用」，核对项目与模型后运行。",
        "Inspect entries and versions first. To use a copy, choose Restore app, review projects and models, then run it.")}</p>
    </div>
    <div className={s.list}>{report.ids.map(id=>{
      const app=state.apps.find(item=>item.id===id);
      return app ? <div className={s.item} key={id}>
        <strong className={s.grow}><bdi>{app.spec.title}</bdi> · v{app.revision}</strong>
        <Button small onClick={()=>go({view:"app",id,tab:"entries"})}>{c("查看副本","View copy")}</Button>
      </div> : <div className={s.item} key={id}><Button small icon="reload" onClick={refresh}>
        {c("刷新应用清单","Refresh apps")}</Button></div>;
    })}</div>
    <div className={s.row}><Button onClick={reset}>{c("打开其他备份","Open another backup")}</Button></div>
  </div>;
}

export function Restore({request}:{request:TransferRequest}) {
  const [decoded,open]=useState<Decoded>();
  const [report,finish]=useState<RestoreReport>();
  const reset=()=>{
    request.setError("");
    open(undefined);
    finish(undefined);
  };
  if (report) return <Result report={report} reset={reset} />;
  if (decoded) return <Review decoded={decoded} request={request} cancel={reset}
    done={restored=>{open(undefined);finish(restored);}} />;
  return <OpenFile request={request} opened={open} />;
}
