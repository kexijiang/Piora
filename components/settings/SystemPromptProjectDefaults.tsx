"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { systemPromptProjectKey, type SystemPromptCatalog } from "@/lib/system-prompt-types";
import { DirectoryPicker } from "../DirectoryPicker";
import { SettingsRow, SettingsSection } from "./SettingsPrimitives";
import controls from "./SettingsPrimitives.module.css";

type ProjectPromptResponse = SystemPromptCatalog & { projectRoot?: string; error?: string };

export function SystemPromptProjectDefaults({ catalog, disabled, onChange }: {
  catalog: SystemPromptCatalog;
  disabled?: boolean;
  onChange: (catalog: SystemPromptCatalog) => void;
}) {
  const { t } = useI18n();
  const [project, setProject] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const defaults = catalog.projectDefaults ?? {};
  const projects = Object.keys(defaults);
  const currentKey = project ? systemPromptProjectKey(project) : "";
  if (currentKey && !Object.hasOwn(defaults, currentKey)) projects.push(currentKey);
  projects.sort((a, b) => a.localeCompare(b));
  const locked = busy || disabled;

  async function selectProject(path: string) {
    setBusy(true);
    setError(null);
    try {
      const validated = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const directory = await validated.json() as { cwd?: string; error?: string };
      if (!validated.ok || !directory.cwd) throw new Error(directory.error ?? `HTTP ${validated.status}`);
      const response = await fetch("/api/system-prompt?projectCwd=" + encodeURIComponent(directory.cwd), { cache: "no-store" });
      const result = await response.json() as ProjectPromptResponse;
      if (!response.ok || !result.projectRoot) throw new Error(result.error ?? `HTTP ${response.status}`);
      setProject(result.projectRoot);
      setBrowsing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save(templateId: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/system-prompt", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectCwd: project, projectDefaultTemplateId: templateId || null }),
      });
      const next = await response.json() as ProjectPromptResponse;
      if (!response.ok || next.error) throw new Error(next.error ?? `HTTP ${response.status}`);
      onChange(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection title={t("system.projectDefaults")} actions={
      <button type="button" className={controls.button} disabled={locked} onClick={() => { setError(null); setBrowsing(true); }}>
        {t("system.chooseProject")}
      </button>
    }>
      <SettingsRow title={t("system.projectDirectory")}>
        <select className={controls.select} aria-label={t("system.projectDirectory")} value={currentKey}
          disabled={locked || !projects.length} onChange={event => setProject(event.target.value)}>
          <option value="">{t("system.chooseProject")}</option>
          {projects.map(key => <option key={key} value={key}>{currentKey === key ? project : key}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow title={t("system.projectDefault")} description={t("system.projectDefaultHint")}>
        <select className={controls.select} aria-label={t("system.projectDefault")} value={defaults[currentKey] ?? ""}
          disabled={locked || !currentKey} onChange={event => void save(event.target.value)}>
          <option value="">{t("system.inheritGlobalDefault")}</option>
          {catalog.templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
        </select>
      </SettingsRow>
      {error && !browsing ? <p role="alert">{error}</p> : null}
      {browsing ? <DirectoryPicker busy={busy} error={error} onCancel={() => setBrowsing(false)} onSelect={path => void selectProject(path)} /> : null}
    </SettingsSection>
  );
}
