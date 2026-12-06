"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "../ModelsExperience.module.css";
import controls from "../settings/SettingsPrimitives.module.css";

export function ModelChannelName({ name, disabled, saveOnBlur = false, onRename }: {
  name: string;
  disabled: boolean;
  saveOnBlur?: boolean;
  onRename: (name: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const active = useRef(false);
  const pending = useRef(false);
  const restoreFocus = useRef(false);

  const finishEditing = useCallback((focusName: boolean) => {
    active.current = false;
    restoreFocus.current = focusName;
    setEditing(false);
  }, []);

  useEffect(() => {
    if (!editing) {
      if (restoreFocus.current) trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
      return;
    }
    input.current?.focus({ preventScroll: true });
    input.current?.select();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !form.current?.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!pending.current) finishEditing(true);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [editing, finishEditing]);

  const startEditing = () => {
    active.current = true;
    setDraft(name);
    setError(null);
    setEditing(true);
  };

  async function save(focusName: boolean) {
    if (!active.current || pending.current || disabled) return;
    const next = draft.trim();
    if (!next) { setError(t("models.providerNameRequired")); return; }
    if (next === name) { finishEditing(focusName); return; }
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      if (await onRename(next)) finishEditing(focusName);
      else if (focusName) window.requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  if (editing) return <form ref={form} className={styles.channelRenameForm} onSubmit={event => { event.preventDefault(); void save(true); }} aria-busy={saving}>
    <input ref={input} className={controls.input} aria-label={t("models.ui.providerName")} value={draft}
      aria-invalid={Boolean(error) || undefined} disabled={disabled || saving}
      onChange={event => { setDraft(event.target.value); setError(null); }}
      onBlur={saveOnBlur ? () => void save(false) : undefined} />
    {!saveOnBlur && <>
      <button type="submit" className={styles.primary} disabled={disabled || saving}>{t(saving ? "i18n.saving" : "i18n.save")}</button>
      <button type="button" className={styles.button} disabled={saving} onClick={() => finishEditing(true)}>{t("i18n.cancel")}</button>
    </>}
    {error && <span role="alert">{error}</span>}
  </form>;

  if (saveOnBlur) return <h3 className={styles.channelName}>
    <button ref={trigger} type="button" className={styles.channelNameButton} disabled={disabled}
      title={t("models.renameProviderOnDoubleClick")} aria-keyshortcuts="Enter F2" onDoubleClick={startEditing}
      onClick={event => { if (event.detail === 0) startEditing(); }}
      onKeyDown={event => { if (event.key === "F2") { event.preventDefault(); startEditing(); } }}>
      {name}
    </button>
  </h3>;

  return <div className={styles.channelName}>
    <h3>{name}</h3>
    <button ref={trigger} type="button" className={styles.button} disabled={disabled} onClick={startEditing}>
      <AliIcon name="edit" size={14} />{t("models.renameProvider")}
    </button>
  </div>;
}
