"use client";

import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useApplicationShortcuts } from "@/hooks/useApplicationShortcuts";
import { useI18n } from "@/hooks/useI18n";
import {
  APPLICATION_SHORTCUTS,
  formatShortcutBinding,
  isMacPlatform,
  recordShortcutFromEvent,
  type ApplicationShortcutId,
} from "@/lib/keyboard-shortcuts";
import { ChatShortcutSettings } from "./ChatShortcutSettings";
import { ShortcutKeycaps } from "./ShortcutKeycaps";
import { useSendShortcut } from "@/hooks/useSendShortcut";
import { DEFAULT_CHAT_SHORTCUTS, type ChatShortcutAction } from "@/lib/send-shortcut";
import { AliIcon } from "./AliIcon";
import styles from "./ShortcutSettings.module.css";

const SHORTCUT_GROUPS = [
  {
    id: "navigation",
    titleKey: "shortcuts.group.navigation",
    includes: (id: ApplicationShortcutId) => id.startsWith("navigate.") || id === "palette.open",
  },
  {
    id: "workspace",
    titleKey: "shortcuts.group.workspace",
    includes: (id: ApplicationShortcutId) => id.startsWith("panel.") || id === "harmony.screenshot",
  },
  {
    id: "input",
    titleKey: "shortcuts.group.input",
    includes: (id: ApplicationShortcutId) => id.startsWith("composer."),
  },
  {
    id: "system",
    titleKey: "shortcuts.group.system",
    includes: (id: ApplicationShortcutId) => id.startsWith("companion.") || id === "settings.general",
  },
] as const;

export function ShortcutSettings({ globalShortcutEnabled, onGlobalShortcutToggle }: { globalShortcutEnabled?: boolean; onGlobalShortcutToggle?: () => void | Promise<void> }) {
  const { t } = useI18n();
  const { bindings, overrides, setBinding, resetBinding, resetAll } = useApplicationShortcuts();
  const { bindings: chatBindings, resetAll: resetChatBindings } = useSendShortcut();
  const [recording, setRecording] = useState<ApplicationShortcutId | null>(null);
  const [error, setError] = useState<{ type: "conflict"; conflict: ApplicationShortcutId } | { type: "reserved"; binding: string } | { type: "registration" } | null>(null);
  useEffect(() => {
    const failed = () => setError({ type: "registration" });
    window.addEventListener("piora:keyboard-shortcut-registration-error", failed);
    return () => window.removeEventListener("piora:keyboard-shortcut-registration-error", failed);
  }, []);
  const mac = isMacPlatform(window.piDesktop?.platform);

  const capture = (id: ApplicationShortcutId, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(null);
      setError(null);
      return;
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      setBinding(id, null);
      setRecording(null);
      setError(null);
      return;
    }
    const binding = recordShortcutFromEvent(event.nativeEvent, mac);
    if (!binding) return;
    const result = setBinding(id, binding);
    if (!result.ok) {
      setError("reserved" in result
        ? { type: "reserved", binding }
        : { type: "conflict", conflict: result.conflict });
      return;
    }
    setError(null);
    setRecording(null);
  };

  const titleFor = (id: ApplicationShortcutId) => t(APPLICATION_SHORTCUTS.find((item) => item.id === id)?.titleKey ?? id);
  const changedCount = Object.keys(overrides).length + (Object.keys(DEFAULT_CHAT_SHORTCUTS) as ChatShortcutAction[]).filter(action => chatBindings[action] !== DEFAULT_CHAT_SHORTCUTS[action]).length;

  return (
    <div className={styles.surface} data-testid="shortcut-settings">
      <header className={styles.heading}>
        <div className={styles.headingCopy}>
          <div>
          <h2>{t("settings.shortcuts")}</h2>
          </div>
        </div>
        <div className={styles.headingActions}>
          <button type="button" className={styles.resetAll} disabled={changedCount === 0} onClick={() => { resetAll(); resetChatBindings(); setError(null); setRecording(null); }}>
            <AliIcon name="reload" size={14} />{t("shortcuts.resetAll")}
          </button>
        </div>
      </header>
      <div className={styles.groups}>
        {SHORTCUT_GROUPS.map((group) => {
          const items = APPLICATION_SHORTCUTS.filter((item) => group.includes(item.id));
          return (
            <section className={styles.group} key={group.id} aria-labelledby={`shortcut-group-${group.id}`}>
              <div className={styles.groupHeading}>
                <div>
                  <h3 id={`shortcut-group-${group.id}`}>{t(group.titleKey)}</h3>
                </div>
              </div>
              {group.id === "system" && onGlobalShortcutToggle ? <div className={styles.globalShortcut} data-settings-id="general.globalShortcut">
                <strong>{t("settings.globalShortcut")}</strong>
                <button type="button" role="switch" aria-label={t("settings.globalShortcut")} aria-checked={Boolean(globalShortcutEnabled)} onClick={() => void onGlobalShortcutToggle()} className={styles.globalSwitch}><span /></button>
              </div> : null}
              <div className={styles.list}>
                {group.id === "input" && <ChatShortcutSettings />}
                {items.map((item) => {
                  const isRecording = recording === item.id;
                  const isChanged = Object.prototype.hasOwnProperty.call(overrides, item.id);
                  return (
                    <div data-settings-id={item.id === "harmony.screenshot" ? "shortcuts.deviceScreenshot" : item.titleKey === "shortcuts.commandPalette" ? "shortcuts.palette" : item.titleKey === "commands.searchChats" ? "shortcuts.search" : item.id === "composer.voiceInput" ? "shortcuts.voice" : undefined} className={styles.row} data-modified={isChanged || undefined} key={item.id}>
                      <div className={styles.copy}>
                        <strong>{t(item.titleKey)}{isChanged ? <span className={styles.modifiedDot} role="img" aria-label={t("shortcuts.modified")} title={t("shortcuts.modified")} /> : null}</strong>
                        <span>{t(item.descriptionKey)}</span>
                      </div>
                      <button
                        type="button"
                        className={styles.recorder}
                        data-recording={isRecording}
                        data-app-shortcuts="preserve"
                        aria-label={t("shortcuts.recordLabel", { command: t(item.titleKey) })}
                        onClick={() => { setRecording(item.id); setError(null); }}
                        onBlur={() => setRecording((current) => current === item.id ? null : current)}
                        onKeyDown={(event) => isRecording && capture(item.id, event)}
                      >
                        {isRecording ? <kbd className={styles.recordingKey}>{t("shortcuts.recording")}</kbd> : bindings[item.id] ? (
                          <ShortcutKeycaps binding={bindings[item.id]} mac={mac} />
                        ) : <span className={styles.unassigned}>{t("shortcuts.unassigned")}</span>}
                        {!isRecording && <AliIcon name="edit" size={14} strokeWidth={1.7} />}
                      </button>
                      <button
                        type="button"
                        className={styles.resetOne}
                        disabled={!isChanged}
                        aria-label={t("shortcuts.resetOneLabel", { command: t(item.titleKey) })}
                        title={t("shortcuts.resetOne")}
                        onClick={() => { resetBinding(item.id); setError(null); }}
                      >
                        <AliIcon name="reload" size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <div className={`${styles.message} ${error ? styles.error : ""}`} role="status">
        <AliIcon name={error ? "alert" : "info"} size={15} />
        {error?.type === "registration"
          ? t("shortcuts.registrationFailed")
          : error?.type === "conflict"
          ? t("shortcuts.conflict", { shortcut: formatShortcutBinding(bindings[error.conflict], mac), command: titleFor(error.conflict) })
          : error?.type === "reserved"
            ? t("shortcuts.reserved", { shortcut: formatShortcutBinding(error.binding, mac) })
            : t("shortcuts.recordHint")}
      </div>
      <p className={styles.note}><AliIcon name="info" size={14} />{t("shortcuts.nativeFindNote")}</p>
    </div>
  );
}
