"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { DshPetAction } from "@/desktop/src/dsh-pet-types";
import type { DesktopExtensionEntry, DesktopExtensionId, DesktopExtensionPreferences, DesktopExtensionState } from "@/desktop/src/desktop-extension-registry";
import { AliIcon } from "./AliIcon";
import { SettingsDisclosure, SettingsPage, SettingsRow, SettingsSection, SettingsSwitch } from "./settings/SettingsPrimitives";
import styles from "./DesktopExtensionsSettings.module.css";
import controls from "./settings/SettingsPrimitives.module.css";

const PREVIEW_LOG_LINE_LENGTH = 500;

function ExtensionLog({ text }: { text: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const lines = text.split(/\r?\n/);
  const hasLongLine = lines.some(line => line.length > PREVIEW_LOG_LINE_LENGTH);
  return <div className={styles.logSection}>
    <div className={styles.logHeading}>
      <span>{t("desktopExtensions.hostLog")}</span>
      {hasLongLine && <button type="button" className={controls.button}
        aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {t(expanded ? "desktopExtensions.collapseLog" : "desktopExtensions.expandLog")}
      </button>}
    </div>
    <pre id={id} className={styles.log} tabIndex={0} aria-label={t("desktopExtensions.hostLog")}>
      {expanded ? text : lines.map(line => line.length > PREVIEW_LOG_LINE_LENGTH ? line.slice(0, PREVIEW_LOG_LINE_LENGTH) + "…" : line).join("\n")}
    </pre>
  </div>;
}

function ExtensionCard({ entry, update }: {
  entry: DesktopExtensionEntry;
  update: (id: DesktopExtensionId, state: DesktopExtensionState) => void;
}) {
  const { t } = useI18n();
  const { manifest, state } = entry;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const capabilities: readonly string[] = manifest.capabilities;
  const pet = manifest.id === "dsh-pet";
  const canCancel = state?.phase === "installing" || state?.phase === "starting";
  const busy = pending || canCancel || state?.phase === "stopping";

  async function change(command: DshPetAction | DesktopExtensionPreferences) {
    const bridge = window.piDesktop?.desktopExtensions;
    if (!bridge || !state || (busy && command !== "cancel" && command !== "folder")) return;
    setPending(true);
    setError(undefined);
    try {
      const next = typeof command === "string"
        ? await bridge.action(manifest.id, command)
        : await bridge.preferences(manifest.id, command);
      update(manifest.id, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  const options = capabilities.includes("sync-tasks") ? ["autoStart", "syncTasks"] as const : ["autoStart"] as const;
  return <article className={styles.extensionCard} data-desktop-extension={manifest.id}>
    <SettingsRow title={<span className={styles.identity} role="heading" aria-level={3}><AliIcon name={pet ? "cat-face" : "smile-face"} size={18} strokeWidth={1.7} />{manifest.name}</span>}
      description={<>{manifest.version} · {t(pet ? "desktopExtensions.petDescription" : "desktopExtensions.memeDescription")}</>}>
      <span className={styles.state} role="status">{t(state ? `desktopExtensions.state.${state.phase}` : "desktopExtensions.unavailable")}</span>
      {canCancel && <button className={controls.button} type="button" disabled={pending} onClick={() => void change("cancel")}>{t("common.cancel")}</button>}
      {!state?.installed && <button className={controls.button} type="button" disabled={!state || busy} onClick={() => void change("install")}>
        {t(pet ? "desktopExtensions.install" : "memes.install")}
      </button>}
      {state?.installed && <>
        <button className={controls.button} type="button" disabled={busy} onClick={() => void change(state.phase === "running" ? "stop" : "start")}>
          {t(state.phase === "running" ? "desktopExtensions.stop" : "desktopExtensions.start")}
        </button>
        <button className={controls.button} type="button" disabled={busy || state.phase !== "running"} onClick={() => void change("settings")}>
          {t(pet ? "desktopExtensions.settings" : "memes.manage")}
        </button>
      </>}
    </SettingsRow>
    {state?.progress && <p role="status" className={styles.state}>{t(`desktopExtensions.progress.${state.progress.stage}`)}
      {state.progress.total ? ` ${Math.floor(state.progress.received / state.progress.total * 100)}%` : ""}</p>}
    {(error || state?.error) && <p className={controls.statusError} role="alert">{error || state?.error}</p>}
    {state?.log && <ExtensionLog text={state.log} />}
    <SettingsDisclosure summary={t("desktopExtensions.detailAction")}>
      {options.map(key => {
        const label = t(`desktopExtensions.${key}`);
        const checked = state?.[key] ?? (key === "syncTasks");
        return <SettingsRow key={key} title={label}>
          <SettingsSwitch checked={checked} label={label} disabled={!state?.installed || busy} onToggle={() => void change({ [key]: !checked })} />
        </SettingsRow>;
      })}
      <div className={styles.actions}>
        {state?.installed && <button className={controls.button} type="button" disabled={busy} onClick={() => void change("uninstall")}>{t("desktopExtensions.uninstall")}</button>}
        {capabilities.includes("data-folder") && <button className={controls.button} type="button" disabled={!state || pending} onClick={() => void change("folder")}>{t("desktopExtensions.folder")}</button>}
      </div>
      {pet && <>
        <p className={styles.state}>{t("desktopExtensions.capabilities")}</p>
        <p className={styles.state}>{t("desktopExtensions.firstRun")}</p>
      </>}
      <p className={styles.state}>{pet && <>{t("desktopExtensions.license")} </>}
        <a href={manifest.source} target="_blank" rel="noreferrer">{t(pet ? "desktopExtensions.source" : "desktopExtensions.memeSource")}</a>
      </p>
    </SettingsDisclosure>
  </article>;
}

export function DesktopExtensionsSettings() {
  const { t } = useI18n();
  const [available, setAvailable] = useState<boolean>();
  const [entries, setEntries] = useState<DesktopExtensionEntry[]>();
  const [error, setError] = useState<string>();
  const viewVersion = useRef(0);
  const update = useCallback((id: DesktopExtensionId, state: DesktopExtensionState) => {
    viewVersion.current++;
    setEntries(current => current?.map(entry => entry.manifest.id === id ? { ...entry, state: { log: entry.state?.log, ...state } } : entry));
  }, []);

  useEffect(() => {
    const bridge = window.piDesktop?.desktopExtensions;
    setAvailable(Boolean(bridge));
    if (!bridge) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const version = viewVersion.current;
      try {
        if (document.visibilityState !== "hidden") {
          const result = await bridge.list();
          if (!disposed && viewVersion.current === version) {
            setEntries(result);
            setError(undefined);
          }
        }
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!disposed) timer = setTimeout(poll, 1500);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);

  return <section className={styles.root} data-settings-id="desktopExtensions">
    <SettingsPage title={t("desktopExtensions.title")}>
      {available === false && <p role="status">{t("desktopExtensions.desktopOnly")}</p>}
      {available !== false && !entries && !error && <p role="status">{t("desktopExtensions.loading")}</p>}
      {error && <p className={controls.statusError} role="alert">{error}</p>}
      {!!entries?.length && <SettingsSection title={t("desktopExtensions.catalog")}>
        <div className={styles.extensionList}>
          {entries.map(entry => <ExtensionCard key={entry.manifest.id} entry={entry} update={update} />)}
        </div>
      </SettingsSection>}
    </SettingsPage>
  </section>;
}
