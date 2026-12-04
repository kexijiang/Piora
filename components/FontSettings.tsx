"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useI18n } from "@/hooks/useI18n";
import {
  CODE_FONT_SIZE_MAX,
  CODE_FONT_SIZE_MIN,
  UI_FONT_SIZE_MAX,
  UI_FONT_SIZE_MIN,
  isCodeFontSize,
  isUiFontSize,
} from "@/lib/font-preferences";
import { SettingsDisclosure, SettingsRow, SettingsSection, SettingsSegmented } from "./settings/SettingsPrimitives";
import controls from "./settings/SettingsPrimitives.module.css";
import styles from "./AppearanceSettings.module.css";
import { LazyMarkdownBody } from "./LazyMarkdownBody";

export function FontSettings() {
  const sizePresetsId = useId();
  const codeSizePresetsId = useId();
  const sizeId = useId();
  const codeSizeId = useId();
  const weightId = useId();
  const { t } = useI18n();
  const { preference, presets, sizes, codeSizes, weights, setFamily, setSize, setCodeSize, setWeight, reset } = useFontPreferences();
  const [fontAvailability, setFontAvailability] = useState<Record<string, boolean>>({ system: true });
  const [sizeDraft, setSizeDraft] = useState(String(preference.size));
  const [codeSizeDraft, setCodeSizeDraft] = useState(String(preference.codeSize));

  useEffect(() => {
    setSizeDraft(String(preference.size));
  }, [preference.size]);

  useEffect(() => {
    setCodeSizeDraft(String(preference.codeSize));
  }, [preference.codeSize]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!document.fonts) return;
      const next: Record<string, boolean> = { system: true };
      await Promise.all(presets.map(async (preset) => {
        if (!preset.checkFamily) return;
        const descriptor = `12px "${preset.checkFamily}"`;
        try {
          await document.fonts.load(descriptor);
          next[preset.id] = document.fonts.check(descriptor);
        } catch {
          next[preset.id] = false;
        }
      }));
      if (!cancelled) setFontAvailability(next);
    })();
    return () => { cancelled = true; };
  }, [presets]);

  const commitSizeDraft = (value: string) => {
    const nextSize = Number(value.trim());
    if (!isUiFontSize(nextSize)) {
      setSizeDraft(String(preference.size));
      return;
    }
    setSize(nextSize);
    setSizeDraft(String(nextSize));
  };

  const commitCodeSizeDraft = (value: string) => {
    const nextSize = Number(value.trim());
    if (!isCodeFontSize(nextSize)) {
      setCodeSizeDraft(String(preference.codeSize));
      return;
    }
    setCodeSize(nextSize);
    setCodeSizeDraft(String(nextSize));
  };

  return (
    <div className={styles.fontSettings}>
      <SettingsSection>
        <SettingsRow title={t("appearance.font.family")}>
          <select className={controls.select} value={preference.family} aria-label={t("appearance.font.family")}
            onChange={(event) => {
              const preset = presets.find(({ id }) => id === event.target.value);
              if (preset) setFamily(preset.id);
            }}>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id} disabled={fontAvailability[preset.id] === false}>
                {t(preset.nameKey)}{fontAvailability[preset.id] === false ? " · " + t("appearance.font.unavailable") : ""}
              </option>
            ))}
          </select>
        </SettingsRow>
        <SettingsRow title={<label htmlFor={sizeId}>{t("appearance.font.size")}</label>}
          description={t("appearance.font.sizeRange", { min: UI_FONT_SIZE_MIN, max: UI_FONT_SIZE_MAX })}>
          <div className={styles.fontNumber}>
            <input id={sizeId} className={controls.input} type="number" list={sizePresetsId}
              min={UI_FONT_SIZE_MIN} max={UI_FONT_SIZE_MAX} step={1} value={sizeDraft}
              onChange={(event) => setSizeDraft(event.target.value)}
              onBlur={(event) => commitSizeDraft(event.currentTarget.value)}
              onKeyDown={(event) => finishFontSizeEdit(event, preference.size)} />
            <span aria-hidden="true">px</span>
            <datalist id={sizePresetsId}>{sizes.map((size) => <option key={size} value={size} />)}</datalist>
          </div>
        </SettingsRow>
        <SettingsRow title={<label htmlFor={codeSizeId}>{t("appearance.font.codeSize")}</label>}
          description={t("appearance.font.codeSizeHint", { min: CODE_FONT_SIZE_MIN, max: CODE_FONT_SIZE_MAX })}
          settingsId="appearance.font.codeSize">
          <div className={styles.fontNumber}>
            <input id={codeSizeId} className={controls.input} type="number" list={codeSizePresetsId}
              min={CODE_FONT_SIZE_MIN} max={CODE_FONT_SIZE_MAX} step={1} value={codeSizeDraft}
              onChange={(event) => setCodeSizeDraft(event.target.value)}
              onBlur={(event) => commitCodeSizeDraft(event.currentTarget.value)}
              onKeyDown={(event) => finishFontSizeEdit(event, preference.codeSize)} />
            <span aria-hidden="true">px</span>
            <datalist id={codeSizePresetsId}>{codeSizes.map((size) => <option key={size} value={size} />)}</datalist>
          </div>
        </SettingsRow>
        <SettingsRow title={t("appearance.font.weight")} description={t("appearance.font.weightHint")} titleId={weightId}>
          <SettingsSegmented value={String(preference.weight)} ariaLabelledBy={weightId}
            options={weights.map((weight) => ({ value: String(weight), label: t(`appearance.font.weight.${weight}`) }))}
            onChange={(value) => {
              const weight = weights.find((candidate) => String(candidate) === value);
              if (weight !== undefined) setWeight(weight);
            }} />
        </SettingsRow>
        <SettingsDisclosure summary={t("appearance.font.recommended")}>
          <div className={styles.fontSamples}>
            {presets.filter((preset) => preset.id !== "system").map((preset) => (
              <button key={preset.id} type="button" className={controls.button} aria-pressed={preference.family === preset.id}
                disabled={fontAvailability[preset.id] === false} onClick={() => setFamily(preset.id)}
                style={{ fontFamily: preset.previewFamily }}>
                <span aria-hidden="true">Aa</span>
                {t(preset.nameKey)}
                <small>{fontAvailability[preset.id] === false ? t("appearance.font.unavailable") : t(`appearance.font.source.${preset.source}`)}</small>
              </button>
            ))}
          </div>
        </SettingsDisclosure>
      </SettingsSection>
      <div className="font-reading-preview">
        <p className="font-reading-preview-label">{t("appearance.font.readingPreview")}</p>
        <LazyMarkdownBody className="markdown-assistant-message">
          {t("appearance.font.readingSample")}
        </LazyMarkdownBody>
      </div>
      <button type="button" className={controls.button} onClick={reset}>{t("appearance.font.reset")}</button>
    </div>
  );
}

function finishFontSizeEdit(event: KeyboardEvent<HTMLInputElement>, currentSize: number) {
  if (event.key !== "Enter" && event.key !== "Escape") return;
  if (event.key === "Escape") event.currentTarget.value = String(currentSize);
  event.preventDefault();
  event.currentTarget.blur();
}
