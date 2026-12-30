"use client";

import { useEffect, useState } from "react";
import { TAB_POLICY_RANGES, type BrowserTabPolicy } from "@/desktop/src/browser/tab-policy";
import { useI18n } from "@/hooks/useI18n";
import { SettingsRow, SettingsSection, SettingsSwitch } from "@/components/settings/SettingsPrimitives";
import styles from "@/components/BrowserSettings.module.css";
import controls from "@/components/settings/SettingsPrimitives.module.css";

const fields = [
  ["residentLimit", "browserPreferences.resident", "browserPreferences.residentHelp"],
  ["agentLimit", "browserPreferences.agentLimit", "browserPreferences.agentHelp"],
  ["idleMinutes", "browserPreferences.idleMinutes"],
  ["recentLimit", "browserPreferences.recentLimit", "browserPreferences.recentHelp"],
] as const;

export function BrowserTabSettings() {
  const { t } = useI18n();
  const [policy, setPolicy] = useState<BrowserTabPolicy>();
  const [status, setStatus] = useState<"loading" | "saving" | "error" | "saved" | "ready">("loading");
  useEffect(() => {
    let cancelled = false;
    const request = window.piDesktop?.browser?.getTabPolicy?.();
    if (request) void request.then(value => {
      if (!cancelled) { setPolicy(value); setStatus("ready"); }
    }).catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, []);
  const save = async () => {
    const setTabs = window.piDesktop?.browser?.setTabPolicy;
    if (!setTabs || !policy || status === "saving") return;
    setStatus("saving");
    try { setPolicy(await setTabs(policy)); setStatus("saved"); }
    catch { setStatus("error"); }
  };
  if (!policy && status !== "error") return null;
  return <SettingsSection title={t("browserPreferences.tabGroup")} settingsId="browser.tabs">
    <form className={styles.tabForm} onSubmit={event => { event.preventDefault(); void save(); }}>
      {policy && fields.map(([key, label, description]) => {
        const [min, max] = TAB_POLICY_RANGES[key];
        const id = "browser-tab-" + key;
        return <SettingsRow key={key} title={<label htmlFor={id}>{t(label)}</label>} description={description && t(description)}>
          <input className={controls.input} id={id} type="number" min={min} max={max} step={1} required
            disabled={status === "saving"} value={Number.isNaN(policy[key]) ? "" : policy[key]}
            onChange={event => { setPolicy({ ...policy, [key]: event.currentTarget.valueAsNumber }); setStatus("ready"); }} />
        </SettingsRow>;
      })}
      {policy && <SettingsRow title={t("browserPreferences.tidy")} description={t("browserPreferences.tidyHelp")}>
        <SettingsSwitch checked={policy.tidyOnFinish} disabled={status === "saving"} label={t("browserPreferences.tidy")}
          onToggle={() => { setPolicy({ ...policy, tidyOnFinish: !policy.tidyOnFinish }); setStatus("ready"); }} />
      </SettingsRow>}
      <div className={styles.downloadFooter}>
        {status === "error" && <span role="alert" className={controls.statusError}>{t("browserPreferences.failedTabs")}</span>}
        {status === "saved" && <span role="status" className={controls.statusText}>{t("browserPreferences.savedTabs")}</span>}
        <div className={styles.downloadActions}>
          <button className={controls.button} disabled={!policy || status === "saving"} type="submit">{t("browserPreferences.saveTabs")}</button>
        </div>
      </div>
    </form>
  </SettingsSection>;
}
