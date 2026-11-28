"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { readSessionTitleModel, readSessionTitlePrompt } from "@/lib/session-title-settings";
import { AliIcon } from "../AliIcon";
import styles from "./TaskRenameDialog.module.css";

export function TaskRenameDialog({ sessionId, title, onClose, onRenamed }: {
  sessionId: string;
  title: string;
  onClose: () => void;
  onRenamed?: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const savePending = useRef(false);
  const optimization = useRef<AbortController | null>(null);
  const [name, setName] = useState(title);
  const [saving, setSaving] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionUrl = `/api/sessions/${encodeURIComponent(sessionId)}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    inputRef.current?.select();
    return () => {
      optimization.current?.abort();
      dialog.close();
    };
  }, []);

  const close = () => {
    if (!savePending.current) onClose();
  };

  const save = async () => {
    if (savePending.current || optimization.current) return;
    const next = name.trim();
    if (next === title) { onClose(); return; }
    savePending.current = true;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(sessionUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      onRenamed?.();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  };

  const optimizeTitle = async () => {
    if (optimization.current || savePending.current) return;
    const controller = new AbortController();
    optimization.current = controller;
    setOptimizing(true);
    setError(null);
    try {
      const titleModel = readSessionTitleModel(window.localStorage);
      const response = await fetch(`${sessionUrl}/auto-name`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          apply: false,
          currentTitle: name.trim() || title,
          instructions: readSessionTitlePrompt(window.localStorage),
          ...(titleModel ?? {}),
        }),
      });
      const body = await response.json().catch(() => ({})) as { title?: string; error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok || !body.title?.trim()) throw new Error(body.error || `HTTP ${response.status}`);
      setName(body.title.trim());
      inputRef.current?.focus();
    } catch (reason) {
      if (!controller.signal.aborted) setError(t("sidebar.optimizeTitleFailed", { error: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      if (optimization.current === controller) {
        optimization.current = null;
        setOptimizing(false);
      }
    }
  };

  const toggleOptimization = () => {
    if (!optimization.current) { void optimizeTitle(); return; }
    optimization.current.abort();
    optimization.current = null;
    setOptimizing(false);
    inputRef.current?.focus();
  };
  const optimizeLabel = t(optimizing ? "sidebar.cancelTitleOptimization" : "sidebar.optimizeTitle");

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-hint`}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={saving}>
        <header className={styles.header}>
          <div>
            <h2 id={`${id}-title`}>{t("sidebar.renameChat")}</h2>
            <p id={`${id}-hint`}>{t("sidebar.renameChatHint")}</p>
          </div>
          <button type="button" className={styles.iconButton} aria-label={t("chat.close")} disabled={saving} onClick={close}>
            <AliIcon name="close" size={15} />
          </button>
        </header>
        <div className={styles.field}>
          <input
            ref={inputRef}
            autoFocus
            aria-label={t("sidebar.chatName")}
            aria-describedby={error ? `${id}-error` : undefined}
            value={name}
            readOnly={saving || optimizing}
            onChange={(event) => { setName(event.target.value); setError(null); }}
          />
          <button type="button" className={styles.iconButton} title={optimizeLabel} aria-label={optimizeLabel} disabled={saving} onClick={toggleOptimization}>
            <AliIcon name={optimizing ? "close" : "sparkles"} size={16} />
          </button>
        </div>
        {optimizing && <p className={styles.feedback} role="status">{t("sidebar.optimizingTitle")}</p>}
        {error && <p className={styles.feedback} id={`${id}-error`} role="alert">{error}</p>}
        <footer className={styles.actions}>
          <button type="button" className="ui-button" disabled={saving} onClick={close}>{t("sidebar.cancel")}</button>
          <button type="submit" className="ui-button" data-variant="primary" disabled={saving || optimizing}>
            {t(saving ? "sidebar.savingName" : "sidebar.saveName")}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
