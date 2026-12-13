"use client";
import { useEffect, useRef, useState } from "react";
import type { Passage, Source, Usage } from "@/lib/studio/types";
import { templates } from "@/lib/studio/templates";
import { AliIcon } from "../AliIcon";
import { post, readAsBase64 } from "./client";
import { bindingFor, usePageState, useRequest, useStudio, useView, type Page } from "./state";
import { filterSources, locationOf } from "./folders/locations";
import { Quote } from "./Quote";
import { CaptureButton } from "./CaptureButton";
import { ContinueWith } from "./Handoff";
import { localError, sourceLabel, stamp } from "./labels";
import { Button, Choice, Confirm, CopyButton, Cost, Empty, Heading, Loading, Notice, Problem, SearchBox, Switcher, Title, s } from "./UI";
import { ModelSelect, ProjectSelect } from "./Forms";
import lib from "./library.module.css";

interface Result { hits: Passage[]; answer?: string; usage?: Usage[]; question: string }

function Results({ result }: { result: Result }) {
  const { c, go, state } = useStudio();
  function from(hit: Passage) {
    const source=state.sources.find(s=>s.id===hit.sourceId && s.digest===hit.digest && s.title===hit.title);
    return source?.path && <span className={s.meta} title={source.project}>{locationOf(source)}</span>;
  }
  function read(hit: Passage) {
    go({ view: "source", id: hit.sourceId, offset: hit.offset, digest: hit.digest });
  }
  return <section className={s.stack}>
    <Heading>{result.question}</Heading>
    {result.answer && <div className={s.box + " " + s.stack}>
      <pre>{result.answer.split(/(\[\d+\])/g).map((part,i) => {
        const index = /^\[(\d+)\]$/.exec(part);
        const hit = index && result.hits[Number(index[1]) - 1];
        return hit ? <button type="button" key={i} className={lib.citation} title={hit.title} onClick={() => read(hit)}>{part}</button> : part;
      })}</pre>
      <div className={s.row}>
        <CopyButton text={result.answer} />
        <Quote title={result.question} text={result.answer + "\n\n" +
          result.hits.map((hit,i) => "[" + (i+1) + "] " + hit.title).join("\n")} />
        <span className={s.hint}>{c("模型整理，点击编号核对原文。", "Model answer. Check citations against the original.")}</span>
      </div>
    </div>}
    {result.usage?.map((u,i) => <div key={i} className={s.row}>
      <span className={s.meta}>{i === 0 ? c("提炼关键词", "Query expansion") : c("整理回答", "Answer")}</span>
      <Cost usage={u} />
    </div>)}
    {result.hits.length ? <div className={s.short}>
      {result.hits.map((hit,i) => <div key={i} className={s.shade + " " + s.short}>
        <div className={s.line}>
          <strong className={s.grow + " " + s.cut}>[{i+1}] {hit.title}</strong>
          <Quote title={hit.title} text={hit.text} />
          <Button small icon="external-link" onClick={() => read(hit)}>{c("定位原文", "Open excerpt")}</Button>
        </div>
        {from(hit)}
        <pre className={lib.excerpt}>{hit.text}</pre>
      </div>)}
    </div> : <Empty icon="file-search" title={c("没有找到相关原文", "No matching passages")}>
      {c("换一个较短的关键词，或检查选中的资料。", "Try a shorter phrase or check the selected sources.")}
    </Empty>}
  </section>;
}

export function Library({ sourceIds }: { sourceIds?:string[] }) {
  const { c, lang, state, go } = useStudio();
  const [q, setQ] = usePageState("query","");
  const [name, setName] = usePageState("name","");
  const [selection, setSelection] = usePageState<string[]>("selection",sourceIds ?? []);
  const [answer, answerWith] = usePageState("answer",false);
  const [result, display] = usePageState<Result | undefined>("result",undefined);
  const [binding, bind] = usePageState("binding",() => bindingFor(lang));
  const request = useRequest();
  function select(ids:string[]) {
    if (request.busy) return;
    display(undefined);
    setSelection(ids);
  }
  const sources = filterSources(state.sources,name);
  const selected = state.sources.filter(s => selection.includes(s.id)).map(r => r.id);
  const missing = selection.length !== selected.length;
  const additional = sources.filter(item=>!selected.includes(item.id));
  function submit() {
    if (!q.trim() || missing || (answer && !selected.length)) return;
    const question = q.trim();
    const info = { query: question, sources: selected.length ? selected : undefined };
    void request.execute(async signal => {
      if (answer) return { ...await post<Omit<Result,"question">>("source.ask", { ...info,binding },signal), question };
      return { hits: await post<Passage[]>("source.search", info, signal),question };
    }, display, false);
  }
  return <div className={s.section}>
    <Title title={c("资料库", "Library")} subtitle={c("本地检索笔记、对话、文档与项目文件，按需交给模型。", "Search notes, chats, documents and project files locally. Ask a model when you choose.")}
      actions={<>
        <Button icon="folder" onClick={() => go({ view:"folder" })}>{c("关联文件夹","Link a folder")}</Button>
        <Button icon="upload" onClick={() => go({ view:"add-source", kind:"upload" })}>{c("导入文档", "Import files")}</Button>
        <Button icon="plus" variant="primary" onClick={() => go({ view:"add-source" })}>{c("添加资料", "Add source")}</Button>
      </>} />
    {state.sources.length || selection.length ? <>
      <form className={s.box + " " + s.stack} onSubmit={e => { e.preventDefault(); submit(); }}>
        <div className={s.row}>
          <Switcher label={c("资料用途", "Search mode")} items={[["search",c("本地检索","Local search")],["ask",c("向模型提问","Ask a model")]]}
            value={answer ? "ask" : "search"} disabled={request.busy} onChange={v => { answerWith(v === "ask"); display(undefined); }} />
          <span className={s.grow} />
          <span className={s.hint}>{missing ? c("范围待核对","Check selection") : selected.length ? c("已选 ","Selected ") + selected.length + c(" 份资料"," sources") : answer ? c("请在下方勾选资料", "Select sources below") : c("搜索全部资料","Searching all sources")}</span>
          {!!selection.length && <Button small disabled={request.busy} variant="plain" onClick={() => select([])}>{c("清除选择","Clear selection")}</Button>}
        </div>
        {missing && <Notice warning>
          {c("部分已选资料暂不可用。请刷新或重新选择检索范围。","Some selected sources are unavailable. Refresh or choose a new scope.")}
          {!!selected.length && <Button small onClick={()=>select(selected)}>{c("仅保留可用资料","Keep available sources")} · {selected.length}</Button>}
        </Notice>}
        <div className={s.row}>
          <SearchBox placeholder={answer ? c("想从这些资料中了解什么？","What would you like to know?") : c("输入关键词查找原文","Find passages by keyword")} value={q} onChange={v => setQ(v.slice(0,600))} />
          {request.busy ? <Button icon="stop" onClick={request.cancel}>{c("停止", "Stop")}</Button> :
            <Button type="submit" variant="primary" icon={answer ? "sparkles" : "search"} disabled={!q.trim() || missing || answer && !selected.length}>
              {answer ? c("生成回答","Get answer") : c("检索","Search")}
            </Button>}
        </div>
        {answer && <div className={s.short}>
          <Notice>{c("模型会先提炼检索词，再根据选中资料的最多 7 段原文回答。最多请求模型两次。", "The model suggests keywords, then answers using up to seven excerpts from selected sources. Up to two model requests.")}</Notice>
          <ModelSelect binding={binding} update={next => bind({ ...binding, ...next })} people={false} />
        </div>}
        <Problem error={request.error} />
        {request.busy && <p className={s.hint} role="status">{c("正在查找相关原文…", "Finding relevant passages…")}</p>}
      </form>
      {result && (result.hits.some(hit => !state.sources.some(source => source.id === hit.sourceId && source.digest === hit.digest))
        ? <Notice warning>{c("原资料已变更，请重新检索。", "A source changed. Search again for current results.")}</Notice> :
        <Results result={result} />)}
      <section className={s.stack}>
        <div className={s.row}>
          <h2 className={s.grow}>{c("我的资料", "My sources")} · {state.sources.length}</h2>
          {!missing && !!selected.length && <Button icon="appstore-add" small onClick={() => go({ view: "editor",
            draft: { spec: templates(lang).find(s => s.icon === "book")!, binding: { ...binding, sources: selected }, from: "template" } })}>
            {c("做成问答应用", "Create Q&A app")}
          </Button>}
          {!!name.trim() && !missing && !!additional.length && additional.length+selected.length<=32 &&
            <Button small disabled={request.busy} onClick={()=>select([...selected,...additional.map(r=>r.id)])}>
              {c("选中筛选结果","Select matches")} · {additional.length}
            </Button>}
          <SearchBox placeholder={c("按名称或路径筛选", "Filter by title or path")} value={name} onChange={setName} />
        </div>
        <div className={s.list}>
          {sources.map(item => <div className={s.line} key={item.id}>
            <input type="checkbox" aria-label={c("选择资料 ", "Select source ") + item.title + (item.path ? " · "+locationOf(item) : "")}
              disabled={request.busy || missing || (!selected.includes(item.id) && selected.length >= 32)}
              checked={selected.includes(item.id)} onChange={e => select(e.target.checked ? [...selected,item.id] : selected.filter(id => id !== item.id))} />
            <button type="button" className={s.click + " " + s.line} onClick={() => go({ view: "source", id: item.id })}>
              <AliIcon name={item.kind === "chat" ? "chat-bubble" : item.kind === "file" ? "folder" : "file"} size={18} />
              <span className={s.grow}><strong className={s.cut}>{item.title}</strong>
                {item.path && <span className={s.meta+" "+s.cut} title={item.project}>{locationOf(item)}</span>}
                <span className={s.meta}>{sourceLabel(item.kind,c)} · v{item.revision} · {item.size.toLocaleString(lang)}{c(" 字", " chars")}</span>
              </span>
              <span className={s.meta}>{stamp(item.updated,lang)}</span>
              <AliIcon name="chevron-right" size={14} />
            </button>
          </div>)}
          {!sources.length && <p className={s.hint}>{c("没有符合条件的资料","No matching sources")}</p>}
        </div>
      </section>
    </> : <Empty icon="database" title={c("给应用准备第一份资料", "Add your first source")}
      action={<div className={s.row}>
        <Button icon="pencil" onClick={() => go({ view: "add-source" })}>{c("写笔记", "Write a note")}</Button>
        <Button icon="link" onClick={() => go({ view: "add-source", kind: "file" })}>{c("关联项目文件", "Link project file")}</Button>
      </div>}>
      {c("支持带文字的 PDF、Word、Excel、Markdown 和纯文本。也可以从对话回复保存问答。", "Use text-based PDFs, Word, Excel, Markdown and plain text, or save a chat exchange.")}
    </Empty>}
  </div>;
}

const maxBytes = 8 * 1024 * 1024;
function Upload() {
  const { c, go, refresh, toast } = useStudio();
  const [files, set] = useState<File[]>([]);
  const [status, mark] = useState<Record<number,string>>({});
  const [saved, save] = useState<Record<number,Source>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRequest();
  function choose(list: FileList | null) {
    if (!list?.length || request.busy) return;
    if (list.length > 32) { request.setError(c("每次最多选择 32 份文档", "Choose up to 32 files at once")); return; }
    set(Array.from(list)); mark({}); save({}); request.setError("");
  }
  function upload() {
    void request.execute(async signal => {
      const result: Source[] = [];
      for (const [i, file] of files.entries()) {
        signal.throwIfAborted();
        if (saved[i]) continue;
        mark(prev => ({ ...prev,[i]:c("正在提取…","Extracting…") }));
        try {
          if (!file.size || file.size > maxBytes) throw new Error("Select a file up to 8 MiB");
          const item = await post<Source>("source.upload", { title: file.name, content: await readAsBase64(file) },signal);
          result.push(item);
          save(prev => ({ ...prev, [i]: item }));
          mark(prev => ({ ...prev,[i]:c("已导入","Added") }));
        } catch (error) {
          if (signal.aborted) return result;
          mark(prev => ({ ...prev, [i]: localError(error,c) }));
        }
      }
      return result;
    }, result => {
      if (result.length) toast(c("已导入 ", "Imported ") + result.length + c(" 份文档", " files"));
      refresh();
    }, false);
  }
  return <div className={s.stack}>
    <input ref={fileInput} type="file" multiple style={{ display: "none" }} aria-label={c("选择文档", "Choose files")} onChange={e => {
      choose(e.target.files); e.target.value = "";
    }} />
    <button type="button" className={lib.drop} onClick={() => fileInput.current?.click()} disabled={request.busy}
      onDragOver={e => { e.preventDefault(); }} onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files); }}>
      <AliIcon name="upload" size={24} /><strong>{c("拖入文档或点击选择", "Drop files or click to select")}</strong>
      <span>{c("支持 PDF 文字层、DOCX、XLSX、Markdown 和常用文本格式", "Text-based PDF, DOCX, XLSX, Markdown and common text files")}</span>
      <span>{c("每份不超过 8 MiB、50 万字。只在本机提取文字。", "Up to 8 MiB and 500,000 characters each. Text is extracted locally.")}</span>
    </button>
    <Problem error={request.error} />
    <div className={s.list}>{files.map((file,i) => <div className={s.item} key={i}>
      <span className={s.grow}>{file.name}</span>
      <span className={s.hint}>{status[i] ?? Math.ceil(file.size / 1024) + " KiB"}</span>
      {saved[i] && <Button small disabled={request.busy} onClick={() => go({ view: "source", id: saved[i].id })}>{c("查看","View")}</Button>}
    </div>)}</div>
    <div className={s.row + " " + s.end}>
      {request.busy ? <Button onClick={request.cancel}>{c("停止导入", "Stop import")}</Button> :
        <Button icon="upload" variant="primary" disabled={!files.length || Object.keys(saved).length === files.length} onClick={upload}>
          {c("导入所选文档", "Import selected files")}
        </Button>}
      {!!Object.keys(saved).length && <Button disabled={request.busy} onClick={() => go({ view:"library" },true)}>{c("返回资料库", "Open library")}</Button>}
    </div>
  </div>;
}
function SourceForm({ source, seed, file }: { source?: Source & { body: string }; seed?: Extract<Page,{ view:"add-source" }>["seed"]; file?: boolean }) {
  const { c, go, project, toast } = useStudio();
  const [title, setTitle] = useState(source?.title || seed?.title || "");
  const [body, setBody] = useState(source?.body ?? (seed?.reply ? [seed.text,seed.reply].filter(Boolean).join("\n\n") : seed?.text) ?? "");
  const [path, setPath] = useState("");
  const [cwd, setCwd] = useState(project);
  const [ack, setAck] = useState(false);
  const request = useRequest();
  const kind = source?.kind ?? (seed?.sessionId ? "chat" : "note");
  return <form className={s.stack} onSubmit={e => {
    e.preventDefault();
    void request.execute(signal => file ? post<Source>("source.file",{ project: cwd, path }, signal) :
      post<Source>("source.note",{ title, body, kind, id: source?.id, revision: source?.revision, sessionId: seed?.sessionId ?? source?.sessionId },signal),
    saved => { toast(c("资料已保存", "Source saved")); go({ view: "source", id: saved.id },true); });
  }}>
    {file ? <>
      <ProjectSelect value={cwd} change={setCwd} required />
      <label className={s.field}><span>{c("项目内的相对路径", "Project-relative path")}</span>
        <input value={path} required onChange={e => setPath(e.target.value)} placeholder="docs/guide.md" maxLength={2048} />
      </label>
      <Notice>{c("先保存一份当前文本。之后可以手动刷新，或启用资料更新规则自动检查变化。", "Save a local text snapshot. Refresh manually or enable a source trigger to check for changes.")}</Notice>
    </> : <>
      <label className={s.field}><span>{c("资料名称", "Source title")}</span>
        <input maxLength={160} value={title} onChange={e => setTitle(e.target.value)} required />
      </label>
      <label className={s.field}><span>{c("正文", "Text")}</span>
        <textarea aria-label={c("正文", "Text")} value={body} rows={12} maxLength={500000} onChange={e => setBody(e.target.value)} required />
      </label>
      {seed?.sessionId && <Choice checked={ack} onChange={setAck}>{c("已核对这段问答，同意作为本地检索资料保存。", "I have reviewed this exchange and want to save it as a local source.")}</Choice>}
    </>}
    <Problem error={request.error} />
    <div className={s.row + " " + s.end}>
      <Button type="submit" variant="primary" disabled={request.busy || !!seed?.sessionId && !ack} icon="save">
        {c("保存资料", "Save source")}
      </Button>
    </div>
  </form>;
}
export function AddSource({ page }: { page: Extract<Page, { view: "add-source" }> }) {
  const { c } = useStudio();
  const [kind, set] = useState<NonNullable<typeof page.kind>>(page.kind ?? "note");
  return <div className={s.section}>
    <Title title={page.seed ? c("存入资料库", "Save to library") : c("添加资料", "Add source")} actions={!page.seed &&
      <Switcher label={c("资料类型", "Source kind")} items={[["note",c("笔记", "Note")],["upload",c("导入文档","Upload")],["file",c("项目文件","Project file")]]} value={kind} onChange={set} />} />
    {kind === "upload" ? <Upload /> : <SourceForm key={kind} seed={page.seed} file={kind === "file"} />}
  </div>;
}

export function ReadSource({ page }: { page: Extract<Page, { view: "source" }> }) {
  const { c, lang, state, go, toast, openSession } = useStudio();
  const { data, error, refresh } = useView<Source & { body: string }>("source", { id: page.id });
  const request = useRequest();
  const [editing, edit] = useState(false);
  const highlight = useRef<HTMLElement>(null);
  const reader = useRef<HTMLPreElement>(null);
  const changed = !!page.digest && page.digest !== data?.digest;
  const offset = page.offset ?? 0;
  useEffect(() => {
    if (data && !changed && page.offset !== undefined) highlight.current?.scrollIntoView({ block: "center" });
  }, [changed,data,page.offset]);
  if (!data) return error ? <Problem error={error} retry={refresh} /> : <Loading />;
  const used = state.apps.filter(a => a.binding.sources.includes(data.id));
  const length = 850;
  return <div className={s.stack}>
    <Title title={data.title} subtitle={sourceLabel(data.kind,c) + " · v" + data.revision + " · " + stamp(data.updated,lang,true)} actions={<>
      {data.sessionId && <Button small icon="chat-bubble" onClick={() => openSession(data.sessionId!)}>{c("原会话", "Original chat")}</Button>}
      {data.kind === "file" && data.path && <Button small icon="folder" disabled={request.busy} onClick={() =>
        go({view:"folder",project:data.project,folder:data.path!.split(/[\\/]/).slice(0,-1).join("/")})}>
        {c("同一目录","Browse folder")}
      </Button>}
      {data.kind === "file" && <Button small icon="reload" disabled={request.busy} onClick={() => {
        void request.execute(signal => post<Source>("source.refresh",{ id: data.id,revision:data.revision },signal),
          next => { refresh(); toast(next.revision === data.revision ? c("文件没有变化", "No changes") : c("已刷新", "Updated")); });
      }}>{c("刷新原文件", "Refresh file")}</Button>}
      {["chat","note"].includes(data.kind) && <Button small icon="edit" onClick={() => edit(!editing)}>
        {editing ? c("取消编辑", "Cancel edit") : c("编辑资料", "Edit source")}
      </Button>}
      {!editing && <CaptureButton title={data.title} text={data.body} reader={reader} />}
      {!editing && <ContinueWith title={data.title + " · v" + data.revision} text={data.body} reader={reader} />}
      {!editing && <Quote title={data.title + " · v" + data.revision} text={data.body} reader={reader} />}
      <CopyButton text={data.body} />
    </>} />
    <Problem error={error || request.error} retry={refresh} />
    {changed && <Notice warning>{c("资料在引用后发生了变化。这里展示当前版本，请回到任务查看当时引用的原文。", "The source changed after citation. This is the current version. Check the run for the earlier excerpt.")}</Notice>}
    {editing ? <SourceForm source={data} /> : <pre ref={reader} className={lib.reader}>
      {page.offset !== undefined && !changed ?
        <>{data.body.slice(0,offset)}<mark ref={highlight}>{data.body.slice(offset,offset+length)}</mark>{data.body.slice(offset+length)}</> : data.body}
    </pre>}
    <details>
      <summary>{c("来源与校验信息", "Source details")}</summary>
      {data.project && <p>{data.project} · {data.path}</p>}
      <code>SHA-256 · {data.digest}</code>
      {data.fileDigest && <div><code>{c("文件", "File")} · {data.fileDigest}</code></div>}
    </details>
    {!!used.length && <div className={s.row}>
      <span className={s.meta}>{c("引用此资料的应用", "Used by")}</span>
      {used.map(app => <Button small key={app.id} onClick={() => go({ view: "app", id: app.id })}>{app.spec.title}</Button>)}
    </div>}
    <div className={s.row}>
      <Button small icon="appstore-add" onClick={() => go({ view: "editor", draft: { spec: templates(lang).find(s => s.icon === "book")!,
        binding: { ...bindingFor(lang), sources: [data.id] }, from: "template" } })}>{c("做成问答应用", "Create Q&A app")}</Button>
      <span className={s.grow} />
      <Confirm small variant="danger" icon="delete" disabled={request.busy}
        prompt={c("移除本地资料和索引？会影响引用它的应用，原文件与已存任务保持不变。", "Remove this local source and index? Linked apps will be affected. Original files and past tasks remain.")}
        onConfirm={() => void request.execute(signal => post("source.delete", { id: data.id, revision: data.revision },signal),
          () => go({ view: "library" },true))}>{c("移除资料", "Remove source")}</Confirm>
    </div>
  </div>;
}
