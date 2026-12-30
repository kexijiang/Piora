"use client";

import { useLayoutEffect, useRef } from "react";
import { useBackground } from "@/hooks/useBackground";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { COLOR_CHANNELS, COLOR_TOKENS, paletteKey } from "@/lib/appearance/theme-colors";
import { getBackgroundPreset } from "@/lib/backgrounds";
import { AliIcon } from "./AliIcon";
import styles from "./ThemePaletteEditor.module.css";

export function ThemePaletteEditor() {
  const { t } = useI18n();
  const { theme } = useTheme();
  const { preference, hydrated, busy, setThemeColor } = useBackground();
  const group = useRef<HTMLFieldSetElement>(null);
  const key = paletteKey(theme, preference);
  const overrides = preference.themeColors?.[key];
  const preset = preference.source === "builtin" && getBackgroundPreset(preference.presetId);
  const name = preset && preset.id !== theme ? t(preset.nameKey) : t(`theme.${theme}.name`);

  // Palette previews are approximations. Read the actual cascade, including
  // the optional theme pack, before opening the native color picker.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const computed = getComputedStyle(root);
      for (const channel of COLOR_CHANNELS) {
        const input = group.current?.elements.namedItem(channel);
        if (!(input instanceof HTMLInputElement)) continue;
        const color = computed.getPropertyValue(COLOR_TOKENS[channel]).trim().toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(color) && input.value !== color) input.value = color;
        input.title = input.value.toUpperCase();
      }
    };
    sync();
    // useTheme may append the stylesheet after this layout effect. Link load
    // events do not bubble, so capture them on the document.
    const onLoad = (event: Event) => {
      if (event.target instanceof HTMLLinkElement && event.target.hasAttribute("data-theme-pack")) sync();
    };
    document.addEventListener("load", onLoad, true);
    return () => document.removeEventListener("load", onLoad, true);
  }, [key, overrides, hydrated]);

  return <fieldset className={styles.editor} ref={group} data-theme-palette={key}
    disabled={!hydrated || busy} aria-label={t("appearance.palette.title", { name })}>
    <div className={styles.heading}>
      <span>{t("appearance.palette.title", { name })}</span>
      <button type="button" disabled={!overrides} className={styles.reset} onClick={() => setThemeColor(theme, null)}>
        <AliIcon name="reload" size={13} />{t("appearance.palette.reset")}
      </button>
    </div>
    <div className={styles.channels}>
      {COLOR_CHANNELS.map(channel => <label className={styles.field} key={channel}>
        <input type="color" name={channel} aria-label={t(`appearance.palette.${channel}`)}
          onInput={event => setThemeColor(theme, { channel, color: event.currentTarget.value })} />
        {t(`appearance.palette.${channel}`)}
      </label>)}
    </div>
  </fieldset>;
}
