"use client";
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { DesktopUpdateState } from "./sidebar/sidebar-types";
import { SettingsRow } from "./settings/SettingsPrimitives";
import styles from "./settings/SettingsPrimitives.module.css";
import updateStyles from "./DesktopUpdateSettings.module.css";

export function DesktopUpdateSourceSetting() {
  const { t } = useI18n();
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const off = window.piDesktop?.onUpdateState?.(value => { revision++; if (!disposed) setState(value); });
    void window.piDesktop?.getUpdateState?.().then(value => { if (!disposed && !revision && value) setState(value); }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; off?.(); };
  }, []);
  const unavailable = !state || state.status === "unsupported";
  const disabled = unavailable || busy || state?.status === "checking" || state?.status === "downloading";
  async function check() {
    if (disabled) return;
    setBusy(true); setFailed(false);
    try {
      const checked = await window.piDesktop?.checkForUpdates?.();
      if (!checked) throw new Error("Unavailable");
      setState(checked);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const latest = state?.latestVersion ?? state?.availableVersion;
  const version = state?.currentVersion
    ? latest
      ? t("settings.updateSourceVersions", { current: state.currentVersion, latest })
      : t("settings.updateCurrentVersion", { current: state.currentVersion })
    : null;
  return (
    <SettingsRow
      settingsId="general.updateSource"
      title={t("settings.updateSource")}
      description={(
        <>
          {version}
          {(busy || state?.status === "checking") && <div role="status">{t("settings.updateChecking")}</div>}
          {state?.status === "up-to-date" && <div role="status">{t("settings.updateSourceNoUpgrade")}</div>}
          {state?.status === "error" && <div role="alert" className={styles.statusError}>{t("settings.updateSourceFailed", { source: "GitHub" })} {state.error}</div>}
          {failed && <div role="alert" className={styles.statusError}>{t("settings.updateSourceSaveError")}</div>}
          {state?.status === "unsupported" && <div role="note">{t(state.unsupportedReason === "non-stable" ? "settings.updateNonStableUnsupported" : "settings.updateScheduleUnsupported")}</div>}
        </>
      )}
    >
      <span className={updateStyles.source}>GitHub</span>
      <button type="button" className={styles.button} disabled={disabled} onClick={() => void check()}>
        {t(state?.status === "error" || failed ? "common.retry" : "settings.updateSourceCheck")}
      </button>
    </SettingsRow>
  );
}
