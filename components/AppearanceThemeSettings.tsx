"use client";

import { useState } from "react";
import { useTheme, type Theme, type ThemePreset } from "@/hooks/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { AppearanceLooks } from "./AppearanceLooks";
import { ThemePaletteEditor } from "./ThemePaletteEditor";
import { useBackground } from "@/hooks/useBackground";
import type { BackgroundPreference } from "@/lib/backgrounds";
import { paletteKey } from "@/lib/appearance/theme-colors";
import styles from "./AppearanceSettings.module.css";

const quickThemes: readonly Theme[] = ["light", "ivory", "nordic", "dark", "midnight", "forest"];

export function AppearanceThemeSettings() {
  const { t } = useI18n();
  const { theme, themes, setTheme } = useTheme();
  const { preference } = useBackground();
  const [moreThemesOpen, setMoreThemesOpen] = useState(false);
  return <div className={styles.themeContent}>
    <section data-settings-id="appearance.theme" aria-labelledby="settings-appearance-theme" className={styles.themeSection}>
      <h3 id="settings-appearance-theme">{t("appearance.theme")}</h3>
      <div role="radiogroup" aria-label={t("appearance.theme")} className={styles.themeSwatches}>
        {quickThemes.map(id => themes.find(preset => preset.id === id)).filter(preset => preset !== undefined).map(preset =>
          <ThemeOption key={preset.id} preset={preset} preference={preference} theme={theme} onSelect={setTheme} translate={t} swatch />)}
      </div>
      <button type="button" className={styles.moreThemes} aria-expanded={moreThemesOpen} onClick={() => setMoreThemesOpen(open => !open)}>
        <AliIcon name={moreThemesOpen ? "chevron-down" : "chevron-right"} size={14} strokeWidth={1.7} />
        <span>{t("theme.more")}</span>
      </button>
      {moreThemesOpen && <div role="radiogroup" aria-label={t("theme.more")} className={styles.themeGrid}>
        {themes.filter(({ id }) => !quickThemes.includes(id)).map(preset => <ThemeOption key={preset.id} preset={preset} preference={preference} theme={theme} onSelect={setTheme} translate={t} />)}
      </div>}
    </section>
    <ThemePaletteEditor />
    <div data-settings-id="appearance.looks"><AppearanceLooks /></div>
  </div>;
}

interface ThemeOptionProps {
  preset: ThemePreset;
  preference: BackgroundPreference;
  theme: Theme;
  onSelect: (next: Theme, origin?: { x: number; y: number }) => void;
  translate: (key: string, params?: Record<string, string | number>) => string;
  swatch?: boolean;
}

function ThemeOption({ preset, preference, theme, onSelect, translate, swatch = false }: ThemeOptionProps) {
  const selected = theme === preset.id;
  const colors = preference.themeColors?.[paletteKey(preset.id, preference)];
  const background = colors?.bg ?? preset.preview.background;
  const label = translate(`theme.${preset.id}.name`);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={swatch ? label : undefined}
      title={swatch ? label : undefined}
      className={`theme-menu-option ${swatch ? styles.themeSwatch : styles.themeOption}`}
      data-theme-id={preset.id}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onSelect(preset.id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      }}
      style={swatch ? { backgroundColor: background } : undefined}
    >
      {!swatch && <>
        <span className={styles.themeChip} aria-hidden="true" style={{ backgroundColor: background }}>
          <span style={{ backgroundColor: colors?.accent ?? preset.preview.accent }} />
        </span>
        <span className={styles.themeName}>{label}</span>
        {selected && <AliIcon name="check" size={14} strokeWidth={1.7} className={styles.themeSelected} />}
      </>}
    </button>
  );
}
