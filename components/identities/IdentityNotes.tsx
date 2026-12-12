"use client";
import { useEffect, useState } from "react";
import type { NoteScope } from "@/lib/identities/types";
import { identityAction, type NotesResult, type NoteView } from "./client";
import { useIdentityText } from "./labels";
import { AliIcon } from "../AliIcon";
import styles from "./IdentityPanel.module.css";

export function IdentityNotes({ id, cwd, roomId, actor, sessionId }: { id: string; sessionId?: string; cwd: string; roomId?: string; actor?: string }) {
  const t = useIdentityText();
  const [result, setResult] = useState<NotesResult>();
  const [draft, setDraft] = useState<{ text: string; scope: NoteScope; noteId?: string; revision?: number }>();
  const [forget, setForget] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    identityAction("notes", { id, cwd, roomId, actor, sessionId }, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(err => { if (!controller.signal.aborted) setError(String(err.message)); });
    return () => controller.abort();
  }, [id, cwd, roomId, actor, sessionId, retry]);
  async function submit(remove?: NoteView) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      setResult(await identityAction("note", { id, cwd, actor, roomId, sessionId, ...(remove
        ? { remove: true, noteId: remove.id, revision: remove.revision } : draft) }));
      setDraft(undefined); setForget("");
    } catch (err) { setError(err instanceof Error ? err.message : t("error")); }
    finally { setBusy(false); }
  }
  return <div className={styles.notes}>
    {error && <div role="alert" className={styles.error}>{error}
      <button type="button" onClick={() => { setError(""); setRetry(v => v + 1); setDraft(undefined); }}>{t("retry")}</button>
    </div>}
    {!result && !error && <div role="status">{t("loading")}</div>}
    {result && (draft ? <form className={styles.noteForm} onSubmit={e => { e.preventDefault(); void submit(); }}>
      <label className={styles.field}>{t("noteText")}
        <textarea rows={3} maxLength={420} required autoFocus value={draft.text} placeholder={t("example")} onChange={e => setDraft({ ...draft, text: e.target.value })}/>
      </label>
      <label className={styles.field}>{t("applies")}
        <select value={draft.scope} onChange={e => setDraft({ ...draft, scope: e.target.value as NoteScope })}>
          {result.scopes.map(scope => <option key={scope} value={scope}>{t(scope)}</option>)}
        </select>
      </label>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>{t("cancel")}</button>
        <button className={styles.primary} disabled={busy || !draft.text.trim()}>{t("save")}</button>
      </div>
    </form> : <>
      <div className={styles.actions}><button type="button" className={styles.link} onClick={() => setDraft({ text: "", scope: roomId ? "room" : "identity" })}>
        <AliIcon name="plus" size={16}/>{t("note")}</button></div>
      {result.notes.length === 0 && <div className={styles.empty}><AliIcon name="brain" size={29}/><strong>{t("noNotes")}</strong>
        {!roomId && <span>{t("noNotesHint")}</span>}</div>}
      {result.notes.map(n => <article key={n.id} className={styles.note}>
        <p>{n.text}</p>
        <div><small>{t(n.scope)} · {t(n.source === "manual" ? "sourceManual" : n.source === "verified" ? "sourceVerified" : "sourceAuto")} · {new Date(n.updatedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</small>
          <button type="button" disabled={busy} aria-label={t("editNote")} onClick={() => { setForget(""); setDraft({ text: n.text, scope: n.scope, revision: n.revision, noteId: n.id }); }}>
            <AliIcon name="pencil" size={15}/></button>
          <button type="button" disabled={busy} className={forget === n.id ? styles.danger : ""} onClick={() => forget === n.id ? void submit(n) : setForget(n.id)}>
            {t(forget === n.id ? "forgetConfirm" : "forget")}</button>
        </div>
      </article>)}
    </>)}
  </div>;
}
