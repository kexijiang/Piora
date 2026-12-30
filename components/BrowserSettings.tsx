"use client";

import { useCallback, useEffect, useState } from "react";
import type { BrowserDownloadPreferences } from "@/desktop/src/browser-preferences";
import { useI18n } from "@/hooks/useI18n";
import { ProfileSettingsHome } from "./workspace/browser/BrowserProfileSection";
import { BrowserTabSettings } from "./workspace/browser/BrowserTabSettings";
import { reopenFromSettings, type ToolsBridge } from "./workspace/browser/shared";
import { SettingsPage, SettingsRow, SettingsSection, SettingsSwitch } from "./settings/SettingsPrimitives";
import styles from "./BrowserSettings.module.css";
import settingsStyles from "./settings/SettingsPrimitives.module.css";

export function BrowserSettings({ requestedPage }: { requestedPage?: string } = {}) {
  const bridge = typeof window === "undefined" ? undefined : window.piDesktop?.browser;
  const content = <BrowserPreferences />;
  return bridge?.tools ? <ProfileSettingsHome requestedPage={requestedPage} bridge={bridge as ToolsBridge} navigate={reopenFromSettings}>{content}</ProfileSettingsHome> : content;
}

function BrowserPreferences() {
  const { t } = useI18n();
  const [preferences, setPreferences] = useState<BrowserDownloadPreferences | null>(null);
  const [directory, setDirectory] = useState("");
  const [askEachTime, setAskEachTime] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"" | "saved" | "error">("");
  const apply = useCallback((value: BrowserDownloadPreferences) => {
    setPreferences(value);
    setDirectory(value.directory);
    setAskEachTime(value.askEachTime);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const request = window.piDesktop?.browser?.getPreferences?.();
    if (!request) { setStatus("error"); return; }
    void request.then(value => { if (!cancelled) apply(value); }).catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [apply]);
  const save = async (reset = false) => {
    const update = window.piDesktop?.browser?.setPreferences;
    if (!update || busy) return;
    setBusy(true); setStatus("");
    try { apply(await update({ directory: reset ? "" : directory, askEachTime })); setStatus("saved"); }
    catch { setStatus("error"); }
    finally { setBusy(false); }
  };
  const browse = async () => {
    setBusy(true); setStatus("");
    try { const selected = await window.piDesktop?.selectDirectory(); if (selected) setDirectory(selected); }
    catch { setStatus("error"); }
    finally { setBusy(false); }
  };
  const disabled = !preferences || busy;
  return (
    <SettingsPage title={t("browserPreferences.title")}>
      <BrowserTabSettings />
      <SettingsSection title={t("browserPreferences.downloadsGroup")} settingsId="browser.downloads">
        <form className={styles.downloadForm} onSubmit={event => { event.preventDefault(); void save(); }}>
          <SettingsRow title={<label htmlFor="browser-download-directory">{t("browserPreferences.directory")}</label>}
            description={preferences && <span id="browser-download-effective">{t("browserPreferences.effective", { path: preferences.effectiveDirectory })}</span>}>
            <input id="browser-download-directory" className={settingsStyles.input} value={directory}
              placeholder={preferences?.effectiveDirectory} aria-describedby={preferences ? "browser-download-effective" : undefined}
              disabled={disabled} spellCheck={false} onChange={event => { setDirectory(event.target.value); setStatus(""); }} />
            <button className={settingsStyles.button} type="button" disabled={disabled} onClick={() => void browse()}>
              {t("browserPreferences.browse")}
            </button>
          </SettingsRow>
          <SettingsRow title={t("browserPreferences.ask")}>
            <SettingsSwitch checked={askEachTime} label={t("browserPreferences.ask")} disabled={disabled}
              onToggle={() => { setAskEachTime(value => !value); setStatus(""); }} />
          </SettingsRow>
          <div className={styles.downloadFooter}>
            {status && <span role={status === "error" ? "alert" : "status"} className={status === "error" ? settingsStyles.statusError : settingsStyles.statusText}>
              {t(status === "saved" ? "browserPreferences.saved" : "browserPreferences.failed")}
            </span>}
            <div className={styles.downloadActions}>
              <button className={settingsStyles.button} type="button" disabled={disabled} onClick={() => void save(true)}>
                {t("browserPreferences.reset")}
              </button>
              <button className={settingsStyles.button} type="submit" disabled={disabled}>{t("browserPreferences.save")}</button>
            </div>
          </div>
        </form>
      </SettingsSection>
      <SettingsSection title={t("browserPreferences.zoom")}>
        <SettingsRow title={t("browserPreferences.zoomHelp")}>
          <div className={styles.zoomKeys} aria-hidden="true">
            <kbd>Ctrl</kbd><kbd>+</kbd><kbd>−</kbd><kbd>0</kbd>
          </div>
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  );
}
