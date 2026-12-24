"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sshRequest } from "@/lib/ssh/client";
import type { SSHFileEntry, SSHSessionSummary } from "@/lib/ssh/types";
import { AliIcon } from "../../AliIcon";
import { cancelFile, enqueueFile, forgetFile, isActive, retryFile, useTransfers, type Transfer } from "./file-transfers";
import { SSHTextEditor } from "./SSHTextEditor";
import styles from "./SSHFileDesk.module.css";

const formatSize = (bytes: number) => bytes < 1024 ? bytes + " B" :
  bytes < 1048576 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
const child = (path: string, name: string) => path.replace(/\/$/, "") + "/" + name;
const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Listing = { path: string; entries: SSHFileEntry[] };
type LocalItem = FileSystemDirectoryHandle | FileSystemFileHandle;
type FolderPicker = (options: { mode: "readwrite" }) => Promise<FileSystemDirectoryHandle>;
const folderPicker = () => (window as Window & { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;

function Transfers({ jobs, online }: { jobs: Transfer[]; online: boolean }) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const states = zh
    ? { waiting: "等待中", running: "传输中", conflict: "目标已存在", done: "已完成", failed: "失败", cancelled: "已取消" }
    : { waiting: "Queued", running: "Transferring", conflict: "Already exists", done: "Complete", failed: "Failed", cancelled: "Cancelled" };
  return <div className={styles.list}>
    {!jobs.length && <div className={styles.hint}>{zh ? "暂无传输任务" : "No transfers yet"}</div>}
    {jobs.map(job => {
      const running = isActive(job);
      const target = job.direction === "upload" ? job.path : [job.localName, job.name].filter(Boolean).join("/");
      const label = running ? (zh ? "取消" : "Cancel") : (zh ? "移除记录" : "Dismiss");
      return <div key={job.id} className={styles.row}>
        <AliIcon name={job.direction} size={15} />
        <div className={styles.job} title={target}>
          <strong className={styles.grow}>{job.name}</strong>
          {job.status === "running" && <progress value={job.transferred} max={job.size || 1} />}
          <span>{states[job.status]} · {running ? formatSize(job.transferred) + " / " : ""}{formatSize(job.size)}</span>
          {job.message && <span role="alert">{job.message}</span>}
        </div>
        {job.status === "conflict" && <button disabled={!online} onClick={() => {
          if (window.confirm((zh ? "确认覆盖此文件？\n" : "Replace this file?\n") + target)) retryFile(job.id, true);
        }}>{zh ? "覆盖" : "Replace"}</button>}
        {(job.status === "failed" || job.status === "cancelled") && <button disabled={!online} onClick={() => retryFile(job.id)}>{t("ssh.retry")}</button>}
        <button title={label} aria-label={label} onClick={() => running ? cancelFile(job.id) : forgetFile(job.id)}><AliIcon name="close" size={14} /></button>
      </div>;
    })}
  </div>;
}

type FileDeskProps = { scope: string; session: SSHSessionSummary; onDirtyChange?: (dirty: boolean) => void };

export function SSHFileDesk(props: FileDeskProps) {
  return <SessionFiles key={props.scope + ":" + props.session.id} {...props} />;
}

function SessionFiles({ scope, session, onDirtyChange }: FileDeskProps) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const online = session.connected;
  const base = "/api/ssh/sessions/" + encodeURIComponent(session.id) + "/files?scope=" + encodeURIComponent(scope);
  const jobs = useTransfers(base);
  const pending = jobs.filter(isActive).length;
  const attention = jobs.some(job => job.status === "conflict" || job.status === "failed");
  const completed = jobs.filter(job => job.status === "done").length;
  const [page, setPage] = useState<"remote" | "local" | "queue">("remote");
  const [listing, setListing] = useState<Listing>({ path: "", entries: [] });
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [change, setChange] = useState<{ item?: SSHFileEntry; name: string } | null>(null);
  const [editing, setEditing] = useState("");
  const [localPath, setLocalPath] = useState<FileSystemDirectoryHandle[]>([]);
  const [localItems, setLocalItems] = useState<LocalItem[]>([]);
  const local = localPath.at(-1);
  const [localRefresh, setLocalRefresh] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const current = useRef(".");
  const navigating = useRef<AbortController | null>(null);
  const ready = online && !!listing.path && !busy;
  const load = useCallback(async (next: string) => {
    navigating.current?.abort();
    const controller = new AbortController();
    navigating.current = controller;
    setBusy(true);
    setError("");
    try {
      const data = await sshRequest<Listing>(base + "&path=" + encodeURIComponent(next), { signal: controller.signal });
      if (controller.signal.aborted) return;
      data.entries.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name));
      current.current = data.path;
      setListing(data);
      setPath(data.path);
    } catch (cause) { if (!controller.signal.aborted) { setPath(current.current); setError(message(cause)); } }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }, [base]);
  const cwd = follow && session.cwd.startsWith("/") ? session.cwd : "";
  useEffect(() => {
    if (online) void load(cwd || current.current);
    return () => navigating.current?.abort();
  }, [cwd, online, load, completed]);
  useEffect(() => {
    if (!local) return;
    let stale = false;
    void (async () => {
      const entries: LocalItem[] = [];
      for await (const item of local.values()) {
        if (stale) return;
        entries.push(item);
      }
      entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
      if (!stale) setLocalItems(entries);
    })().catch(reason => { if (!stale) setError(message(reason)); });
    return () => { stale = true; };
  }, [local, localRefresh, completed]);

  const browse = (next: string) => {
    setFollow(false); setChange(null); void load(next);
  };
  const chooseFolder = async () => {
    try {
      const pick = folderPicker();
      if (!pick) { picker.current?.click(); return; }
      const selected = await pick.call(window, { mode: "readwrite" });
      setLocalItems([]); setLocalPath([selected]); setError("");
    } catch (cause) { if (!(cause instanceof DOMException && cause.name === "AbortError")) setError(message(cause)); }
  };
  const upload = (files: File[]) => {
    if (!ready || !files.length) return;
    for (const file of files) {
      if (file.size > 100 * 1024 * 1024) { setError(file.name + " · " + t("ssh.fileTooLarge")); continue; }
      enqueueFile({ base, name: file.name, file, size: file.size, path: child(listing.path, file.name) });
    }
    setPage("queue");
  };
  const download = (entry: SSHFileEntry) => {
    if (entry.size > 100 * 1024 * 1024) { setError(t("ssh.fileTooLarge")); return; }
    enqueueFile({ base, name: entry.name, size: entry.size, path: entry.path, directory: local });
    setPage("queue");
  };
  const submit = async () => {
    if (!change || !ready) return;
    if (!change.name.trim() || /[\0/]/.test(change.name) || /^\.{1,2}$/.test(change.name)) {
      setError(zh ? "请输入有效名称" : "Enter a valid name"); return;
    }
    const target = change.item?.path ?? child(listing.path, change.name);
    setBusy(true);
    try {
      await sshRequest(base + "&path=" + encodeURIComponent(target), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: change.item ? "rename" : "mkdir", name: change.name }) });
      setChange(null); await load(current.current);
    } catch (cause) { setError(message(cause)); setBusy(false); }
  };

  const mkdir = zh ? "新建目录" : "New folder";
  const rename = zh ? "重命名" : "Rename";
  const choose = zh ? "选择本地文件夹" : "Choose local folder";
  const drag = zh ? "拖入文件上传到当前远程目录" : "Drop files to upload to this remote folder";
  const uploadButton = <button disabled={!ready} title={drag} onClick={() => picker.current?.click()}>
    <AliIcon name="upload" size={14} />{t("ssh.upload")}</button>;
  return <section className={styles.desk} aria-label={t("ssh.files")} onDragOver={event => {
    if (!editing && event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(ready); }
  }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
  onDrop={event => {
    event.preventDefault(); setDragging(false);
    if (!editing) upload(Array.from(event.dataTransfer.files));
  }}>
    <input hidden type="file" multiple ref={picker} onChange={event => {
      upload(Array.from(event.target.files ?? [])); event.target.value = "";
    }} />
    {editing ? <SSHTextEditor path={editing} online={online} onDirtyChange={onDirtyChange}
      url={base.replace("/files?", "/files/text?") + "&path=" + encodeURIComponent(editing)}
      close={() => setEditing("")} saved={() => void load(current.current)} /> : <>
      <nav className={styles.bar}>
        <button aria-pressed={page === "remote"} onClick={() => setPage("remote")}>{zh ? "远程" : "Remote"}</button>
        <button aria-pressed={page === "local"} onClick={() => setPage("local")}>{zh ? "本地" : "Local"}</button>
        <button aria-pressed={page === "queue"} data-attention={attention} onClick={() => setPage("queue")}>
          {zh ? "传输" : "Transfers"}{pending ? " " + pending : attention ? " !" : ""}</button>
        <div className={styles.grow} />{uploadButton}
      </nav>
      {!online && <div className={styles.error} role="status">{t("ssh.offline")}</div>}
      {error && <div className={styles.error} role="alert">{error}<button onClick={() => setError("")} aria-label={zh ? "关闭提示" : "Dismiss"}><AliIcon name="close" size={13} /></button></div>}
      {page === "remote" && <>
        <form className={styles.bar} onSubmit={event => { event.preventDefault(); if (online) browse(path || "."); }}>
          <button type="button" disabled={!ready || listing.path === "/"} title={t("ssh.up")} aria-label={t("ssh.up")} onClick={() => browse(parent(listing.path))}><AliIcon name="arrowup" size={14} /></button>
          <input aria-label={t("ssh.path")} value={path} onChange={event => setPath(event.target.value)} spellCheck={false} />
          <button disabled={!online || busy} aria-label={t("ssh.go")} title={t("ssh.go")}><AliIcon name="arrowright" size={14} /></button>
          <button type="button" disabled={!online || busy} aria-label={t("ssh.refresh")} title={t("ssh.refresh")} onClick={() => void load(current.current)}><AliIcon name="reload" size={14} /></button>
          <button type="button" disabled={!ready} aria-label={mkdir} title={mkdir} onClick={() => setChange({ name: "" })}><AliIcon name="folder-add" size={15} /></button>
        </form>
        {change && <form className={styles.bar} onSubmit={event => { event.preventDefault(); void submit(); }}>
          <input autoFocus placeholder={change.item ? rename : mkdir} aria-label={t("ssh.name")} value={change.name}
            onChange={event => setChange({ ...change, name: event.target.value })} onKeyDown={event => { if (event.key === "Escape") setChange(null); }} />
          <button disabled={!ready}>{change.item ? rename : mkdir}</button>
          <button type="button" aria-label={zh ? "取消" : "Cancel"} onClick={() => setChange(null)}><AliIcon name="close" size={14} /></button>
        </form>}
        <div className={styles.list}>
          {busy && <div className={styles.hint} role="status">{t("ssh.loading")}</div>}
          {!busy && ready && !listing.entries.length && <div className={styles.hint}>{t("ssh.empty")} · {drag}</div>}
          {listing.entries.map(item => {
            const dir = item.type === "directory";
            const to = local ? " → " + local.name : "";
            return <div className={styles.row} key={item.path}>
              <button disabled={!ready || item.type === "other"} className={styles.name} title={item.name + (dir ? "" : zh ? " · 编辑文本" : " · Edit text")}
                onClick={() => dir ? browse(item.path) : setEditing(item.path)}>
                <AliIcon name={dir ? "folder" : "file"} size={15} /><span className={styles.grow}>{item.name}</span>
              </button>
              {item.type === "file" && <>
                <span className={styles.size}>{formatSize(item.size)}</span>
                <button disabled={!ready} aria-label={t("ssh.download") + " " + item.name + to} title={t("ssh.download") + to}
                  onClick={() => download(item)}><AliIcon name="download" size={14} /></button>
              </>}
              <button disabled={!ready} aria-label={rename + " " + item.name} title={rename} onClick={() => setChange({ item, name: item.name })}><AliIcon name="edit" size={14} /></button>
            </div>;
          })}
        </div>
        <footer className={styles.footer}>
          <label><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} />
            {zh ? "跟随终端目录" : "Follow terminal"}</label>
          <span className={styles.grow} title={local?.name}>{local ? "↓ " + local.name : follow && !cwd ? t("ssh.cwdUnknown") : t("ssh.fileCount", { count: listing.entries.length })}</span>
        </footer>
      </>}
      {page === "local" && <>{!local ? <div className={styles.hint}>
        <p>{zh ? "选择本地文件夹，上传其中的文件并接收下载。也可直接选择或拖入文件。" : "Choose a local folder for uploads and downloads, or drop files here."}</p>
        {typeof window !== "undefined" && folderPicker() && <button onClick={() => void chooseFolder()}><AliIcon name="folder-open" size={15} />{choose}</button>}
        {uploadButton}
      </div> : <>
        <div className={styles.bar}>
          <button title={t("ssh.up")} aria-label={t("ssh.up")} disabled={localPath.length < 2} onClick={() => setLocalPath(old => old.slice(0, -1))}><AliIcon name="arrowup" size={14} /></button>
          <button title={choose} aria-label={choose} onClick={() => void chooseFolder()}><AliIcon name="folder-open" size={15} /></button>
          <strong className={styles.grow}>{localPath.map(dir => dir.name).join("/")}</strong>
          <button aria-label={t("ssh.refresh")} onClick={() => setLocalRefresh(n => n + 1)}><AliIcon name="reload" size={14} /></button>
          <button title={zh ? "断开本地目录" : "Disconnect folder"} aria-label={zh ? "断开本地目录" : "Disconnect folder"}
            onClick={() => { setLocalPath([]); setLocalItems([]); }}><AliIcon name="close" size={14} /></button>
        </div>
        <div className={styles.list}>
          {!localItems.length && <div className={styles.hint}>{t("ssh.empty")}</div>}
          {localItems.map(item => <div className={styles.row} key={item.name}>
            <button className={styles.name} title={item.name} disabled={item.kind === "file" && !ready} onClick={() => {
              if (item.kind === "directory") { setLocalItems([]); setLocalPath(old => [...old, item]); }
              else void item.getFile().then(file => upload([file])).catch(cause => setError(message(cause)));
            }}>
              <AliIcon name={item.kind === "directory" ? "folder" : "file"} size={15} /><span className={styles.grow}>{item.name}</span>
              {item.kind === "file" && <><AliIcon name="upload" size={14} />{t("ssh.upload")}</>}
            </button>
          </div>)}
        </div>
        <footer className={styles.footer}><span className={styles.grow}>{t("ssh.upload")} → {listing.path}</span></footer>
      </>}</>}
      {page === "queue" && <Transfers jobs={jobs} online={online} />}
    </>}
    {dragging && <div className={styles.overlay}>{drag}</div>}
  </section>;
}
