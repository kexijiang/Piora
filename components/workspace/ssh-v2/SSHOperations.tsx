"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sshRequest } from "@/lib/ssh/client";
import type { SSHOperationSnapshot } from "@/lib/ssh/operations";
import type { SSHSessionSummary } from "@/lib/ssh/types";
import type { SSHJob } from "@/lib/ssh/jobs";
import { SSHPreferences } from "./SSHPreferences";
import styles from "./SSHOperations.module.css";

const states = { running: "运行中", completed: "已完成", failed: "失败", stopping: "停止中", interrupted: "已中断" };
type Page = "jobs" | "ports" | "logs" | "settings";

export function SSHOperations({ scope, session }: { scope: string; session: SSHSessionSummary }) {
  const { locale } = useI18n();
  const zh = locale === "zh-CN";
  const [page, setPage] = useState<Page>("jobs");
  const [data, setData] = useState<SSHOperationSnapshot>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState("");
  const [expanded, setExpanded] = useState<SSHJob | null>(null);
  const [draft, setDraft] = useState("");
  const version = useRef(0);
  const url = "/api/ssh/sessions/" + encodeURIComponent(session.id) + "/operations?scope=" + encodeURIComponent(scope);
  useEffect(() => {
    if (pending || page === "settings") return;
    const controller = new AbortController();
    const current = ++version.current;
    let timer: number;
    async function refresh() {
      try {
        const snapshot = await sshRequest<SSHOperationSnapshot>(url, { signal: controller.signal });
        if (!controller.signal.aborted && current === version.current) {
          setData(snapshot);
          setOffline("");
        }
      } catch (e) { if (!controller.signal.aborted) setOffline(String(e)); }
      if (!controller.signal.aborted && current === version.current) timer = window.setTimeout(refresh, document.hidden ? 10000 : 1500);
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [url, pending, page, session.busy, session.connected]);

  const run = async (body: object) => {
    if (pending) return false;
    version.current++;
    setError("");
    setPending(true);
    try {
      setData(await sshRequest<SSHOperationSnapshot>(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
      return true;
    } catch (cause) { setError(String(cause)); return false; }
    finally { setPending(false); }
  };
  const labels = zh ? { jobs: "后台命令", ports: "端口映射", logs: "会话日志", settings: "设置" }
    : { jobs: "Jobs", ports: "Ports", logs: "Logs", settings: "Settings" };
  const stop = zh ? "停止" : "Stop";
  return <div className={styles.root}>
    <nav className={styles.nav}>
      {(Object.keys(labels) as Page[]).map(key => <button key={key} aria-pressed={page === key}
        onClick={() => { setPage(key); setError(""); }}>{labels[key]}{key === "logs" && data?.recording && <span aria-hidden="true"> ●</span>}</button>)}
    </nav>
    <section className={styles.content}>
      {(error || offline) && <div role="alert" className={styles.error}>{error || offline}</div>}
      {page === "settings" && <SSHPreferences />}
      {data && page === "jobs" && <>
        {session.agentSessionId ? <small>{zh ? "这里显示 AI 的后台命令。切换到手动控制后，可自行启动命令。" : "AI jobs appear here. Switch to manual control to start your own command."}</small>
          : <form className={styles.stack} onSubmit={async e => {
            e.preventDefault();
            const timeout = Number(new FormData(e.currentTarget).get("timeout"));
            if (await run({ action: "startJob", command: draft, timeout })) setDraft("");
          }}>
            <textarea value={draft} onChange={e => setDraft(e.target.value)} disabled={pending} maxLength={100000}
              placeholder={zh ? "在此终端后台运行命令" : "Run in this terminal"} aria-label={zh ? "后台命令" : "Command"} rows={2} required />
            <div className={styles.row}>
              <label>{zh ? "超时（秒）" : "Timeout (s)"} <input required name="timeout" type="number" min={1} max={86400} defaultValue={data.settings.backgroundSeconds} /></label>
              <button className={styles.primary} disabled={pending || !session.connected || session.busy || !draft.trim()}>{zh ? "后台运行" : "Run"}</button>
            </div>
          </form>}
        {!data.jobs.length && <small>{zh ? "暂无后台命令。切换标签不会中断运行。" : "No jobs. Switching tabs keeps jobs running."}</small>}
        {data.jobs.map(job => <article className={styles.item} key={job.id}>
          <div className={styles.row}>
            <strong>{zh ? states[job.state] : job.state}</strong><small>{new Date(job.startedAt).toLocaleTimeString(locale)} · {job.timeout}s</small>
            {job.state === "running" && <button disabled={pending} onClick={() => void run({ action: "stopJob", id: job.id })}>{stop}</button>}
            {job.exitCode != null && <span>exit {job.exitCode}</span>}
          </div>
          {job.error && <small className={styles.error}>{job.error}</small>}
          {job.output && <pre>{expanded?.id === job.id && expanded.offset === job.offset ? expanded.output : job.output}</pre>}
          {job.truncated && <button onClick={async () => {
            if (expanded?.id === job.id && expanded.offset === job.offset) return setExpanded(null);
            try { setExpanded(await sshRequest<SSHJob>(url + "&job=" + job.id)); } catch (cause) { setError(String(cause)); }
          }}>{expanded?.id === job.id && expanded.offset === job.offset ? (zh ? "收起" : "Collapse") : (zh ? "查看更多输出（最近 128 K 字符）" : "More output (last 128 K characters)")}</button>}
        </article>)}
      </>}
      {data && page === "ports" && <>
        <form className={styles.stack} onSubmit={e => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void run({ action: "forward", host: String(form.get("host")).trim(), localPort: Number(form.get("local")), remotePort: Number(form.get("remote")) });
        }}>
          <label className={styles.field}><span>{zh ? "本地端口" : "Local port"} <small>{zh ? "0 自动分配" : "0 for automatic"}</small></span><input name="local" required type="number" min={0} max={65535} defaultValue={0} /></label>
          <label className={styles.field}><span>{zh ? "远端目标地址" : "Destination host"}</span><input name="host" required maxLength={253} defaultValue="127.0.0.1" /></label>
          <label className={styles.field}><span>{zh ? "远端端口" : "Remote port"}</span><input name="remote" required type="number" min={1} max={65535} placeholder="8080" /></label>
          <small>{zh ? "仅监听本机 127.0.0.1。终端断开时停止映射。" : "Listens on 127.0.0.1 only. Disconnecting stops the forward."}</small>
          <button className={styles.primary} disabled={pending || !session.connected}>{zh ? "启动映射" : "Start forwarding"}</button>
        </form>
        {data.forwards.map(item => <article key={item.id} className={styles.item}>
          <code>127.0.0.1:{item.localPort} → {item.host}:{item.remotePort}</code>
          <div className={styles.row}><small>{zh ? "活动连接" : "Active connections"} · {item.active}</small>
            <button disabled={pending} onClick={() => void run({ action: "unforward", id: item.id })}>{stop}</button></div>
          {item.error && <small className={styles.error}>{item.error}</small>}
        </article>)}
      </>}
      {data && page === "logs" && <>
        <small>{zh ? "按需记录终端输出，可能包含敏感信息。仅在内存保留最近约 100 万字符，关闭标签后清除。" : "Output can contain sensitive data. Only the last 1M characters stay in memory, cleared when the tab closes."}</small>
        <div className={styles.row}>
          <button className={styles.primary} disabled={pending || (!session.connected && !data.recording)}
            onClick={() => void run({ action: "record", enabled: !data.recording })}>
            {data.recording ? (zh ? "停止记录" : "Stop logging") : (zh ? "开始记录" : "Start logging")}
          </button>
          {!!data.logSize && <a href={url + "&log=1"} download={"ssh-" + session.id.slice(0, 8) + ".log"}>{zh ? "导出" : "Export"}</a>}
          <button disabled={pending || !data.logSize} onClick={() => { if (window.confirm(zh ? "清空此终端的会话日志？" : "Clear this log?")) void run({ action: "clearLog" }); }}>{zh ? "清空" : "Clear"}</button>
        </div>
        <small>{data.logSize.toLocaleString(locale)} {zh ? "字符" : "characters"}{data.logTruncated ? (zh ? " · 早期记录已截断" : " · Earlier data discarded") : ""}</small>
        {data.logPreview && <pre>{data.logPreview}</pre>}
      </>}
    </section>
  </div>;
}
