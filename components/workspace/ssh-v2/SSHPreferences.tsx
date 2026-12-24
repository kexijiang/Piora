"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sshRequest } from "@/lib/ssh/client";
import type { SSHSettings } from "@/lib/ssh/settings";
import styles from "./SSHOperations.module.css";

export function SSHPreferences() {
  const { locale } = useI18n();
  const zh = locale === "zh-CN";
  const [values, setValues] = useState<SSHSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void sshRequest<SSHSettings>("/api/ssh/settings", { signal: controller.signal })
      .then(setValues).catch(e => { if (!controller.signal.aborted) setError(String(e)); });
    return () => controller.abort();
  }, []);
  const fields = [
    ["timeoutSeconds", zh ? "前台命令" : "Foreground timeout", 1, 3600],
    ["backgroundSeconds", zh ? "后台命令" : "Background timeout", 1, 86400],
    ["keepaliveSeconds", zh ? "SSH / TCP 保活间隔" : "SSH / TCP keepalive", 0, 300],
  ] as const;
  return <form className={styles.stack} onChange={() => setSaved(false)} onSubmit={async e => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSaving(true);
    setError("");
    try {
      const next = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]));
      await sshRequest("/api/ssh/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      setSaved(true);
    } catch (cause) { setError(String(cause)); }
    finally { setSaving(false); }
  }}>
    {values && <>
      {fields.map(([key, label, min, max]) => <label key={key} className={styles.field}>
        <span>{label} <small>{min}–{max} {zh ? "秒" : "s"}</small></span>
        <input name={key} type="number" required min={min} max={max} defaultValue={values[key]} disabled={saving} />
      </label>)}
      <small>{zh ? "超时设置从下一条命令生效。保活对新连接生效，设为 0 可关闭。连续 3 次无响应后断开。" : "Timeouts apply to new commands. New connections close after 3 missed keepalives. Set 0 to disable keepalive."}</small>
      <div className={styles.row}><button className={styles.primary} disabled={saving}>{zh ? "保存设置" : "Save settings"}</button>
        {saved && <span role="status">{zh ? "已保存" : "Saved"}</span>}</div>
    </>}
    {error && <div className={styles.error} role="alert">{error}</div>}
  </form>;
}
