import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sshRequest, SSHRequestError } from "@/lib/ssh/client";
import { AliIcon } from "../../AliIcon";
import styles from "./SSHFileDesk.module.css";

interface DocumentState {
  text: string;
  version: string;
  bom: string;
  eol: string;
}

export function SSHTextEditor({ url, path, online, close, saved, onDirtyChange }: {
  url: string; path: string; online: boolean; close: () => void; saved: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh-CN";
  const [file, setFile] = useState<DocumentState | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const dirty = file !== null && text !== file.text;
  const discard = () => !dirty || window.confirm(zh ? "放弃尚未保存的修改？" : "Discard unsaved changes?");

  useEffect(() => {
    const controller = new AbortController();
    void sshRequest<{ text: string; version: string }>(url, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      const bom = data.text.startsWith("\uFEFF") ? "\uFEFF" : "";
      const eol = data.text.match(/\r\n|\n|\r/)?.[0] || "\n";
      const normalized = data.text.slice(bom.length).replace(/\r\n?|\n/g, "\n");
      setFile({ ...data, text: normalized, bom, eol });
      setText(normalized);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      if (reason instanceof SSHRequestError && [413, 415].includes(reason.status ?? 0)) {
        setError("invalidText");
      } else setError(reason.message);
    });
    return () => controller.abort();
  }, [url, attempt]);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = async () => {
    if (!online || saving || !file || !dirty) return;
    setSaving(true);
    setError("");
    try {
      const body = file.bom + text.replace(/\n/g, file.eol);
      if (new Blob([body]).size > 2 * 1024 * 1024) throw new Error(zh ? "文本超过 2 MB" : "Text exceeds 2 MB");
      const { version } = await sshRequest<{ version: string }>(url, {
        method: "PUT", body, headers: { "If-Match": '"' + file.version + '"' },
      });
      setFile({ ...file, text, version });
      saved();
    } catch (reason) {
      if (reason instanceof SSHRequestError && reason.status === 409) {
        setError(zh ? "远程文件已更改，未覆盖。请先复制修改，再重新加载。" : "Remote file changed. Copy your edits before reloading.");
      } else setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setSaving(false); }
  };
  const reload = zh ? "重新加载" : "Reload";
  const closeLabel = zh ? "关闭编辑器" : "Close editor";
  return <div className={styles.editor}>
    <header className={styles.bar}>
      <strong className={styles.grow} title={path}>{dirty && "● "}{path.split("/").pop()}</strong>
      <button title={reload} aria-label={reload} disabled={saving || !online} onClick={() => {
        if (discard()) { setFile(null); setError(""); setAttempt(n => n + 1); }
      }}><AliIcon name="reload" size={14} /></button>
      <button disabled={!online || saving || !dirty} onClick={() => void save()} title="Ctrl+S"><AliIcon name="save" size={14} />{saving ? "…" : zh ? "保存" : "Save"}</button>
      <button title={closeLabel} aria-label={closeLabel} disabled={saving} onClick={() => { if (discard()) close(); }}><AliIcon name="close" size={14} /></button>
    </header>
    {error && <div className={styles.error} role="alert">{error === "invalidText"
      ? zh ? "仅可编辑 2 MB 以内的 UTF-8 文本" : "Only UTF-8 text up to 2 MB can be edited"
      : error}</div>}
    {file ? <textarea aria-label={path} value={text} disabled={saving} spellCheck={false} wrap="off" onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault(); event.stopPropagation(); void save();
        }
      }} /> : !error && <div className={styles.hint}>{zh ? "正在打开远程文件…" : "Opening remote file…"}</div>}
  </div>;
}
