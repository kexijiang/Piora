"use client";
import { useEffect, useRef, useState } from "react";
import type { DirectoryList, DocumentMeta, FolderScope, LinkedDocument, ReviewedFile, ReviewItem } from "@/lib/studio/folders/contracts";
import { post } from "../client";
import { ProjectSelect } from "../Forms";
import { usePageState, useRequest, useStudio, type Page } from "../state";
import { Button, Choice, Problem, Title, s } from "../UI";
import { ChooseFiles } from "./ChooseFiles";
import { Receipt, ReviewFiles } from "./ReviewFiles";
import f from "./folder.module.css";

function normalized(path:string) {
  return path.replaceAll("\\","/").replace(/\/+$/,"");
}

export function Folder({page}:{page:Extract<Page,{view:"folder"}>}) {
  const {c,project} = useStudio();
  const [scope,setScope] = usePageState<FolderScope>("folder-scope",()=>({
    project: page.project ?? project ?? "", folder: page.folder ?? "", nested: false,
  }));
  const [list,show] = useState<DirectoryList>();
  const [paths,select] = useState<string[]>([]);
  const [review,inspect] = useState<ReviewItem[]>();
  const [receipt,saved] = usePageState<LinkedDocument[]|undefined>("folder-receipt",undefined);
  const [action,setAction] = useState<"scan"|"review"|"link">("scan");
  const request = useRequest();
  const title = useRef<HTMLDivElement>(null);
  const locked = request.busy || !!paths.length;
  const outdated = request.error && !!review;
  const caption = receipt ? c("资料已就绪","Sources ready") : review ? c("确认要保存的资料","Choose what to save") :
    c("关联文件夹","Link a folder");
  useEffect(()=>{
    if (review || receipt) title.current?.focus();
  },[review,receipt]);

  function reset() {
    select([]); show(undefined); inspect(undefined); saved(undefined); request.setError("");
  }
  function browse(folder = scope.folder) {
    if (!scope.project || request.busy) return;
    const next={...scope,folder:normalized(folder)};
    reset();
    setScope(next);
    setAction("scan");
    void request.execute(signal=>post<DirectoryList>("source.folder.scan",next,signal),show,false);
  }
  function check(files:DocumentMeta[]) {
    setAction("review");
    const marks=files.map(({path,stamp})=>({path,stamp}));
    void request.execute(signal=>post<ReviewItem[]>("source.folder.review",{...scope,files:marks},signal),inspect,false);
  }
  function link(selected:ReviewedFile[],acknowledge:boolean) {
    setAction("link");
    const files=selected.map(({path,stamp,token})=>({path,stamp,token}));
    void request.execute(signal=>post<LinkedDocument[]>("source.folder.link",{...scope,files,acknowledge},signal),items=>{
      saved(items); inspect(undefined); show(undefined); select([]);
    });
  }

  return <div className={s.stack}>
    <div ref={title} tabIndex={-1} className={f.header}>
      <Title title={caption} subtitle={review || receipt ? [scope.project,scope.folder].filter(Boolean).join(" / ") :
        c("先查看目录，再勾选要读取的文件。资料保存在本机，不会新增后台监视。","List file names first, then choose what to read. Sources stay on this computer. No folder watcher is added.")}
        actions={review && <Button disabled={request.busy} onClick={()=>{inspect(undefined); request.setError("");}}>
          {c("返回选择","Back to files")}
        </Button>}/>
    </div>
    {receipt ? <Receipt files={receipt} again={()=>browse()} /> :
      review ? <ReviewFiles review={review} disabled={request.busy} confirm={link} /> : <>
        <form className={s.box+" "+s.stack} onSubmit={e=>{e.preventDefault(); if(!locked) browse();}}>
          <fieldset disabled={locked} className={f.fields}>
            <ProjectSelect required value={scope.project} change={v=>{reset();setScope({...scope,project:v??"",folder:""});}}/>
            <label className={s.field}><span>{c("项目内的目录","Folder in project")}</span>
              <input value={scope.folder} maxLength={2048} placeholder={c("留空从项目根目录开始","Leave blank to start at the project root")}
                onChange={e=>{reset();setScope({...scope,folder:e.target.value});}}/>
            </label>
          </fieldset>
          <div className={s.row}>
            <Choice checked={scope.nested} disabled={locked} onChange={nested=>{reset(); setScope({...scope,nested});}}>
              {c("包含下级目录","Include subfolders")}
            </Choice>
            <span className={s.grow}/>
            {scope.folder && <Button disabled={locked || !scope.project} variant="plain"
              onClick={()=>browse(normalized(scope.folder).split("/").slice(0,-1).join("/"))}>
              {c("上一级","Up one level")}
            </Button>}
            <Button type="submit" variant={list ? "normal" : "primary"} icon={list ? "reload" : "folder"} disabled={locked || !scope.project}>
              {list ? c("重新查看","List again") : c("查看目录","List files")}
            </Button>
          </div>
          {!list && <p className={s.hint}>
            {c("支持带文字的 PDF、Word、Excel、Markdown、TXT、CSV 和 TSV。每份最多 8 MiB，每批最多 32 份、32 MiB。","Text-based PDFs, Word, Excel, Markdown, TXT, CSV and TSV. Up to 8 MiB each. Choose up to 32 files and 32 MiB per batch.")}
          </p>}
        </form>
        {list && <ChooseFiles list={list} disabled={request.busy} paths={paths} change={select} choose={check} open={browse} />}
      </>}
    {request.busy && <div className={s.row} role="status">
      <span className={s.grow+" "+s.hint}>{action==="scan" ? c("正在列出文件名…","Listing names…") :
        action==="review" ? c("正在提取所选文档的正文…","Reading selected documents…") :
        c("正在重新校验并建立本地索引…","Rechecking files and indexing locally…")}</span>
      {action!=="link" && <Button icon="stop" onClick={request.cancel}>{c("停止","Stop")}</Button>}
    </div>}
    <Problem error={request.error} />
    {outdated && <div className={s.row}>
      <Button icon="reload" onClick={()=>browse()}>{c("重新查看目录","List files again")}</Button>
    </div>}
  </div>;
}
