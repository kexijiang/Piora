"use client";

import { useI18n } from "@/hooks/useI18n";
import { DesktopAutoLaunchSetting } from "../DesktopAutoLaunchSetting";
import { DesktopUpdateScheduleSetting } from "../DesktopUpdateScheduleSetting";
import { DesktopUpdateSourceSetting } from "../DesktopUpdateSourceSetting";
import { SettingsPage, SettingsRow, SettingsSection } from "./SettingsPrimitives";
import styles from "./SettingsPrimitives.module.css";

export function GeneralSettingsPage({ desktop, onOpenOnboarding }: { desktop: boolean; onOpenOnboarding?: () => void }) {
  const { t } = useI18n();

  return (
    <SettingsPage title={t("settings.general")}>
      {desktop && (
        <>
          <SettingsSection title={t("settings.group.startup")}>
            <DesktopAutoLaunchSetting />
          </SettingsSection>
          <SettingsSection title={t("settings.group.updates")}>
            <DesktopUpdateSourceSetting />
            <DesktopUpdateScheduleSetting />
          </SettingsSection>
        </>
      )}
      {onOpenOnboarding && (
        <SettingsSection title={t("settings.group.help")}>
          <SettingsRow title={t("settings.firstRunGuideTitle")} settingsId="general.onboarding">
            <button className={styles.button} type="button" onClick={onOpenOnboarding}>
              {t("settings.firstRunGuideAction")}
            </button>
          </SettingsRow>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
