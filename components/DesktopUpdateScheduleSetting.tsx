"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { SettingsRow, SettingsSwitch } from "./settings/SettingsPrimitives";
import styles from "./settings/SettingsPrimitives.module.css";
import updateStyles from "./DesktopUpdateSettings.module.css";
import type { DesktopUpdateState } from "./sidebar/sidebar-types";

export function DesktopUpdateScheduleSetting() {
  const { t } = useI18n();
  const [state, setState] = useState<{ enabled: boolean; time: string; supported: boolean; unsupportedReason?: DesktopUpdateState["unsupportedReason"] } | null>(null);
  const [time, setTime] = useState("03:00");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let disposed = false;
    void window.piDesktop?.getUpdateSchedule?.().then((value) => {
      if (!disposed && value) { setState(value); setTime(value.time); }
    }).catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; };
  }, []);

  async function save(enabled: boolean, nextTime = time) {
    if (!state?.supported || saving || !/^([01]\d|2[0-3]):[0-5]\d$/.test(nextTime)) return;
    setSaving(true); setError(false);
    try {
      const value = await window.piDesktop?.setUpdateSchedule?.({ enabled, time: nextTime });
      if (!value) throw new Error("Unavailable");
      setState(value); setTime(value.time);
    } catch { setError(true); }
    finally { setSaving(false); }
  }

  const unsupported = state && !state.supported;
  return (
    <>
      <SettingsRow
        settingsId="general.updateSchedule"
        title={t("settings.updateSchedule")}
        description={unsupported && <span id="desktop-update-schedule-unavailable" role="note">{t(state.unsupportedReason === "non-stable" ? "settings.updateNonStableUnsupported" : "settings.updateScheduleUnsupported")}</span>}
      >
        <SettingsSwitch checked={state?.enabled ?? false} label={t("settings.updateSchedule")}
          describedBy={unsupported ? "desktop-update-schedule-unavailable" : undefined}
          disabled={!state?.supported || saving} busy={saving} onToggle={() => void save(!state?.enabled, state?.time)} />
      </SettingsRow>
      {state?.supported && (
        <SettingsRow title={<label htmlFor="desktop-update-time">{t("settings.updateScheduleTime")}</label>}>
          <input id="desktop-update-time" className={`${styles.input} ${updateStyles.time}`} type="time" value={time} disabled={saving}
            onChange={(event) => setTime(event.target.value)} />
          <button className={styles.button} type="button" disabled={saving || time === state.time || !time} onClick={() => void save(state.enabled)}>{t("i18n.save")}</button>
        </SettingsRow>
      )}
      {error && <p className={`${styles.statusError} ${updateStyles.error}`} role="alert">{t("settings.updateScheduleError")}</p>}
    </>
  );
}
