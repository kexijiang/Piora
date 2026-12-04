"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { DesktopAutoLaunchState } from "@/desktop/src/auto-launch";
import { SettingsRow, SettingsSwitch } from "./settings/SettingsPrimitives";

const UNSUPPORTED_STATE: DesktopAutoLaunchState = { supported: false, enabled: false };

export function DesktopAutoLaunchSetting() {
  const { t } = useI18n();
  const [state, setState] = useState<DesktopAutoLaunchState | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const bridge = window.piDesktop?.getAutoLaunchState;
    if (!bridge) {
      setState(UNSUPPORTED_STATE);
      return;
    }
    try {
      setState(await bridge());
    } catch {
      setState({ supported: true, enabled: false, error: "read-failed" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    const bridge = window.piDesktop?.setAutoLaunchEnabled;
    if (!bridge || !state?.supported || saving) return;
    setSaving(true);
    try {
      setState(await bridge(!state.enabled));
    } catch {
      setState((current) => ({
        supported: true,
        enabled: current?.enabled ?? false,
        error: "update-failed",
      }));
    } finally {
      setSaving(false);
    }
  };

  const description = state === null
    ? t("settings.autoLaunchLoading")
    : !state.supported
      ? t("settings.autoLaunchUnsupported")
      : state.error === "approval-required"
        ? t("settings.autoLaunchApprovalRequired")
        : state.error
          ? t("settings.autoLaunchFailed")
          : null;

  return (
    <SettingsRow
      title={t("settings.autoLaunch")}
      settingsId="general.autoLaunch"
      description={description && <span role="status">{description}</span>}
    >
      <SettingsSwitch
        checked={state?.enabled ?? false}
        label={t("settings.autoLaunch")}
        disabled={state === null || !state.supported || saving}
        busy={saving}
        onToggle={() => void toggle()}
      />
    </SettingsRow>
  );
}
