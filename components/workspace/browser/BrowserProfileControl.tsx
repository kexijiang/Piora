"use client";

import { useId, useState } from "react";
import type { DesktopBrowserProfile } from "@/components/sidebar/sidebar-types";
import { useI18n } from "@/hooks/useI18n";
import styles from "./BrowserProfileControl.module.css";

export function BrowserProfileControl({ profile, hasTabs, save }: {
  profile: DesktopBrowserProfile;
  hasTabs: boolean;
  save: (profile: DesktopBrowserProfile) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<DesktopBrowserProfile | null>(null);
  const [saving, setSaving] = useState(false);
  const mode = profile.isolated ? t("browser.profileIsolated") : t("browser.profileShared");
  return <div className={styles.control}>
    <button type="button" className={styles.trigger} aria-expanded={Boolean(draft)} aria-controls={draft ? id : undefined}
      aria-label={t("browser.profileSettings", { mode, label: profile.label ? ` · ${profile.label}` : "" })}
      onClick={() => setDraft(draft ? null : profile)}>
      {mode}{profile.label && ` · ${profile.label}`}
    </button>
    {draft && <form id={id} className={styles.form} onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      try { if (await save(draft)) setDraft(null); }
      finally { setSaving(false); }
    }}>
      <div className={styles.fields}>
        <label>
          {t("browser.profileMode")}
          <select value={draft.isolated ? "isolated" : "shared"} disabled={hasTabs || saving} onChange={event => setDraft({ ...draft, isolated: event.target.value === "isolated" })}>
            <option value="shared">{t("browser.profileShared")}</option>
            <option value="isolated">{t("browser.profileIsolated")}</option>
          </select>
        </label>
        <label>
          {t("browser.profileLabel")}
          <input value={draft.label} disabled={saving} maxLength={48} onChange={event => setDraft({ ...draft, label: event.target.value })} />
        </label>
        <button type="submit" disabled={saving || (hasTabs && draft.isolated !== profile.isolated)}>{t("browser.profileSave")}</button>
      </div>
      <p>{t(hasTabs ? "browser.profileCloseTabs" : "browser.profileHelp")}</p>
    </form>}
  </div>;
}
