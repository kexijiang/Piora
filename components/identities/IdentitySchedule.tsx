"use client";

import { useEffect, useRef, useState } from "react";
import type { AutomationSummary } from "@/lib/automation-types";
import { SCHEDULES } from "@/lib/automations/schedules";
import type { SessionInfo } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { useIdentityText } from "./labels";
import styles from "./IdentityPanel.module.css";

async function request(url: string, options?: RequestInit) {
  const response = await fetch("/api/automations" + url, { cache: "no-store", ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.error || "HTTP " + response.status);
  return payload;
}

export function IdentitySchedule({ session, open }: { session: SessionInfo; open: (id: string) => void }) {
  const text = useIdentityText();
  const { t, locale } = useI18n();
  const [jobs, setJobs] = useState<AutomationSummary[]>();
  const [prompt, setPrompt] = useState("");
  const [rule, setRule] = useState<string>(SCHEDULES.find(option => option.id === "daily")!.rule);
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const submission = useRef<{ id: string; body: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await request("?sessionId=" + encodeURIComponent(session.id), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJobs(data.automations);
        setError("");
        timer = setTimeout(load, 15_000);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : text("error"));
      }
    }
    if (!busy && !draft) void load();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [busy, draft, refresh, session.id, text]);

  async function save(job?: AutomationSummary) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const label = t(SCHEDULES.find(s => s.rule === rule)!.labelKey);
      const name = session.identity?.name || session.name;
      const body = job ? { status: job.status === "ACTIVE" ? "PAUSED" : "ACTIVE" } : {
        kind: "heartbeat", name: name + " · " + label, prompt: prompt.trim(), rrule: rule,
        target: { type: "session", sessionId: session.id, sessionName: name, cwd: session.cwd },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", notificationPolicy: "important_updates",
      };
      const payload = JSON.stringify(body);
      const headers = new Headers({ "Content-Type": "application/json" });
      if (!job) {
        if (submission.current?.body !== payload) submission.current = { id: crypto.randomUUID(), body: payload };
        headers.set("X-Piora-Submission-Id", submission.current.id);
      }
      await request(job ? "/" + encodeURIComponent(job.id) : "", { method: job ? "PATCH" : "POST", headers, body: payload });
      submission.current = null;
      setDraft(false); setPrompt("");
    } catch (err) { setError(err instanceof Error ? err.message : text("error")); }
    finally { setBusy(false); }
  }

  return <div className={styles.notes}>
    <p className={styles.scheduleHint}>{text("scheduleHint")}</p>
    {error && <div role="alert" className={styles.error}>{error}
      {!draft && <button type="button" onClick={() => setRefresh(n => n + 1)}>{text("retry")}</button>}</div>}
    {draft ? <form className={styles.noteForm} onSubmit={e => { e.preventDefault(); void save(); }}>
      <label className={styles.field}>{t("automations.prompt")}
        <textarea required rows={4} maxLength={20000} autoFocus value={prompt} placeholder={text("scheduleExample")}
          onChange={e => setPrompt(e.target.value)} />
      </label>
      <label className={styles.field}>{t("automations.frequency")}
        <select value={rule} onChange={e => setRule(e.target.value)}>
          {SCHEDULES.map(option => <option key={option.id} value={option.rule}>{t(option.labelKey)}</option>)}
        </select>
      </label>
      <div className={styles.actions}>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => { submission.current = null; setDraft(false); setError(""); }}>{text("cancel")}</button>
        <button type="submit" className={styles.primary} disabled={busy || !prompt.trim()}>{text(busy ? "working" : "save")}</button>
      </div>
    </form> : <>
      {!jobs && !error && <p role="status">{text("loading")}</p>}
      {jobs && <div className={styles.actions}>
        <button className={styles.link} type="button" disabled={busy} onClick={() => setDraft(true)}>
          <AliIcon name="plus" size={15}/>{t("automations.new")}</button>
      </div>}
      {!jobs?.length && jobs && <div className={styles.empty}>{t("automations.empty")}</div>}
      {jobs?.map(job => <article className={styles.note} key={job.id}>
        <p className={styles.schedulePrompt}>{job.prompt}</p>
        <div>
          <small>{job.running ? t("automations.run.running") : job.status === "PAUSED" ? t("automations.paused")
            : job.nextRunAt ? t("automations.nextRun") + " " + new Date(job.nextRunAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : job.name}
          </small>
          <button type="button" disabled={busy} onClick={() => void save(job)}>{t(job.status === "ACTIVE" ? "automations.pause" : "automations.resume")}</button>
          <button type="button" disabled={busy} onClick={() => open(job.id)}>{text("scheduleDetails")}<AliIcon name="chevron-right" size={12}/></button>
        </div>
      </article>)}
    </>}
  </div>;
}
