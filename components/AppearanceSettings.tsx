"use client";

import { useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AppearanceThemeSettings } from "./AppearanceThemeSettings";
import { AppearanceResetButton } from "./AppearanceResetButton";
import { FontSettings } from "./FontSettings";
import { BackgroundSettings } from "./BackgroundSettings";
import { InterfaceTransparencySettings } from "./InterfaceTransparencySettings";
import { SettingsTabs } from "./settings/SettingsPrimitives";
import primitiveStyles from "./settings/SettingsPrimitives.module.css";
import styles from "./AppearanceSettings.module.css";

const TABS = ["theme", "font", "background", "transparency"] as const;
type AppearanceTab = typeof TABS[number];

export function AppearanceSettings() {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const id = useId();
  const [activeTab, setActiveTab] = useState<AppearanceTab>("theme");
  return (
    <div className={`${styles.appearance} settings-embedded-surface`}>
      <header className={styles.header}>
        <h2>{t("settings.page.appearance")}</h2>
        <AppearanceResetButton compact />
      </header>
      <SettingsTabs value={activeTab} onChange={setActiveTab} label={t("appearance.tabs.label")}
        options={TABS.map((tab) => ({ value: tab, id: `${id}-tab-${tab}`, panelId: `${id}-panel-${tab}`, label: t(`appearance.tabs.${tab}`) }))} />
      {/* Keep drafts mounted when switching tabs; settings search can reveal a hidden panel. */}
      {TABS.map(tab => <div key={tab} className={styles.panel} role="tabpanel" tabIndex={0}
        id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} hidden={activeTab !== tab}>
        {tab === "theme" && <>
          <section className={styles.languageSection} data-settings-id="language" aria-labelledby={`${id}-language-heading`}>
            <h3 id={`${id}-language-heading`}>{t("appearance.applicationLanguage")}</h3>
            <select className={primitiveStyles.select} value={locale} aria-labelledby={`${id}-language-heading`}
              onChange={(event) => setLocale(event.target.value as typeof locale)}>
              {supportedLocales.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </section>
          <AppearanceThemeSettings />
        </>}
        {tab === "font" && <div data-settings-id="appearance.font"><FontSettings /></div>}
        {tab === "background" && <div data-settings-id="appearance.background"><BackgroundSettings className={styles.background} /></div>}
        {tab === "transparency" && <div data-settings-id="appearance.transparency"><InterfaceTransparencySettings /></div>}
      </div>)}
    </div>
  );
}
