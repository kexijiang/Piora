"use client";

import { useI18n } from "@/hooks/useI18n";
import { SettingsPage } from "./SettingsPrimitives";
import controls from "./SettingsPrimitives.module.css";
import styles from "./EmbeddedSettingsPage.module.css";

export function SettingsProjectEmpty({ title, onChoose }: { title: string; onChoose: () => void }) {
  const { t } = useI18n();
  return <div className={styles.scroll}>
    <SettingsPage title={title} description={t("settings.capabilities.noProject")}>
      <div><button type="button" className={controls.button} onClick={onChoose}>{t("projectMenu.switchProject")}</button></div>
    </SettingsPage>
  </div>;
}
