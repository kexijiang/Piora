"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { sendAgentCommand } from "@/lib/agent-client";
import { CapabilityPrimer } from "./CapabilityPrimer";
import type { SkillInfo, SkillInstallInfo, SkillsResponse, SkillUpdateResult } from "@/lib/api-types";
import type { SkillSource } from "@/lib/skill-sources/types";
import { SkillDiscovery } from "./skills/Discover";
import { SkillSources } from "./skills/Sources";
import { skillsRequest } from "./skills/client";
import { updateSkillWithConfirmation } from "./skills/update-skill";
import {
  formatSkillRequestError,
  formatSkillVersion,
  skillUpdateKey,
  type ManagedInstallSummary,
} from "./skills/skill-ui-helpers";
import { SettingsTabs } from "./settings/SettingsPrimitives";
import styles from "./skills/Skills.module.css";
import { AliIcon } from "./AliIcon";
import { SettingsSwitch } from "./settings/SettingsPrimitives";

interface Props {
  cwd: string;
  onClose: () => void;
  embedded?: boolean;
  sessionId?: string | null;
  onReloaded?: () => void;
}

export function SkillsConfig({ cwd, onClose, embedded = false, sessionId, onReloaded }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"discover" | "installed" | "sources">("discover");
  const [sourceEditor, setSourceEditor] = useState<string | null>();
  const [sources, setSources] = useState<SkillSource[]>([]), [skills, setSkills] = useState<SkillInfo[]>([]);
  const [managedInstalls, setManagedInstalls] = useState<ManagedInstallSummary[]>([]);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [reloadNeeded, setReloadNeeded] = useState(false);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const [updates, setUpdates] = useState<Record<string, SkillUpdateResult>>({}), [projectValid, setProjectValid] = useState(false);
  const [diagnostics, setDiagnostics] = useState<SkillsResponse["diagnostics"]>([]);
  const ref = useRef<HTMLDivElement>(null), generation = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;
  useFocusTrap(ref, !embedded, { onEscape: onClose });
  const loadSources = useCallback(async () => { const data = await skillsRequest<{ sources: SkillSource[] }>("/sources"); setSources(data.sources); }, []);
  const loadSkills = useCallback(async () => {
    const current = ++generation.current;
    try {
      const data = await skillsRequest<SkillsResponse>(cwd ? `?cwd=${encodeURIComponent(cwd)}` : "");
      if (current === generation.current) {
        setSkills(data.skills);
        setManagedInstalls(data.managedInstalls || []);
        setDiagnostics(data.diagnostics || []);
        setProjectValid(Boolean(cwd && data.projectResourcesLoaded));
      }
    } catch (e) {
      if (current === generation.current) {
        setProjectValid(false);
        setError(formatSkillRequestError(e, tRef.current));
      }
      const global = await skillsRequest<SkillsResponse>("");
      if (current === generation.current) {
        setSkills(global.skills);
        setManagedInstalls(global.managedInstalls || []);
      }
    }
  }, [cwd]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(""); setUpdates({});
    void Promise.all([loadSkills(), loadSources()]).catch(e => { if (!cancelled) setError(formatSkillRequestError(e, tRef.current)); }).finally(() => { if (!cancelled) setLoading(false); });
    const current = generation.current;
    return () => { cancelled = true; generation.current = current + 1; };
  }, [loadSkills, loadSources]);
  const effectiveCwd = projectValid ? cwd : "";
  function configureSource(id: string | null) { setSourceEditor(id); setTab("sources"); }
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(formatSkillRequestError(e, t)); } finally { setBusy(false); }
  }
  const updatableSkills = useMemo(() => {
    return skills.filter((skill) => {
      if (!skill.install || skill.install.pinned) return false;
      const status = updates[skillUpdateKey(skill.install)];
      return status?.state === "update-available" && !status.localModified;
    });
  }, [skills, updates]);

  const checkInstall = useCallback(async (install?: SkillInstallInfo) => {
    const data = await skillsRequest<{ updates: SkillUpdateResult[] }>("/check", {
      cwd: effectiveCwd || undefined,
      package: install?.package,
      scope: install?.scope,
    });
    const nextEntries = Object.fromEntries(data.updates.map((u) => [`${u.scope}:${u.package}`, u]));
    setUpdates((previous) => ({ ...previous, ...nextEntries }));
    if (!install) {
      const checked = data.updates.filter((u) => u.state !== "unsupported").length;
      const available = data.updates.filter((u) => u.state === "update-available").length;
      setReloadNeeded(false);
      if (checked === 0) setNotice(t("skills.checkSummaryNone"));
      else if (available > 0) setNotice(t("skills.checkSummaryUpdates", { checked, count: available }));
      else setNotice(t("skills.checkSummaryUpToDate", { checked }));
    }
    return install ? nextEntries[skillUpdateKey(install)] : undefined;
  }, [effectiveCwd, t]);

  const updateOne = useCallback(async (skill: SkillInfo) => {
    const install = skill.install;
    if (!install) return;
    if (!await updateSkillWithConfirmation(install, skill.name, effectiveCwd, t)) return;
    await loadSkills();
    setUpdates((previous) => {
      const next = { ...previous };
      delete next[skillUpdateKey(install)];
      return next;
    });
    setNotice(t("skills.updateSuccess", { name: skill.name }));
    setReloadNeeded(true);
  }, [effectiveCwd, loadSkills, t]);

  const updateAll = useCallback(async () => {
    if (!updatableSkills.length) return;
    let updated = 0;
    let failed = 0;
    let firstError = "";
    const clearedKeys: string[] = [];
    for (const skill of updatableSkills) {
      const install = skill.install;
      if (!install) continue;
      try {
        await skillsRequest("/update", {
          cwd: effectiveCwd || undefined,
          scope: install.scope,
          package: install.package,
          installId: install.installId,
        });
        updated += 1;
        clearedKeys.push(skillUpdateKey(install));
      } catch (e) {
        failed += 1;
        if (!firstError) firstError = `${skill.name}: ${formatSkillRequestError(e, t)}`;
      }
    }
    await loadSkills();
    if (clearedKeys.length > 0) {
      setUpdates((previous) => {
        const next = { ...previous };
        for (const k of clearedKeys) delete next[k];
        return next;
      });
    }
    if (failed === 0) {
      setNotice(t("skills.updateAllSuccess", { count: updated }));
      setReloadNeeded(true);
    } else {
      if (updated > 0) {
        setNotice(t("skills.updateAllPartial", { updated, failed }));
        setReloadNeeded(true);
      }
      setError(firstError || t("skills.updateAllPartial", { updated, failed }));
    }
  }, [effectiveCwd, loadSkills, t, updatableSkills]);

  const handleDiscoverUpdated = useCallback(async (install: SkillInstallInfo, name?: string) => {
    await loadSkills();
    setUpdates((previous) => {
      const next = { ...previous };
      delete next[skillUpdateKey(install)];
      return next;
    });
    setNotice(name ? t("skills.updateSuccess", { name }) : t("skills.reload"));
    setReloadNeeded(true);
  }, [loadSkills, t]);

  const reloadCurrentSession = useCallback(async () => {
    if (!sessionId) return;
    await sendAgentCommand(sessionId, { type: "reload" });
    onReloaded?.();
    setReloadNeeded(false);
    setNotice(t("skills.sessionReloaded"));
  }, [onReloaded, sessionId, t]);

  const content = <div ref={ref} className={`${styles.shell} ${embedded ? styles.embedded : ""}`} role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={t("common.skills")}>
    <header className={styles.header}><div><h2>{t("common.skills")}</h2>{!embedded && <span className={styles.muted}>{t("skills.intro")}</span>}</div>{!embedded && <button onClick={onClose}>{t("skills.close")}</button>}</header>
    <div className={styles.tabs}>
      <SettingsTabs value={tab} label={t("common.skills")} onChange={(value) => { setSourceEditor(undefined); setTab(value); }}
        options={(["discover", "installed", "sources"] as const).map((value) => ({ value, id: `skills-tab-${value}`, panelId: "skills-panel", label: t(`skills.${value}`) }))} />
    </div>
    {error && <div role="alert" className={`${styles.notice} ${styles.error}`}>{error}</div>}
    {notice && (
      <div role="status" className={`${styles.notice} ${styles.noticeRow}`}>
        <span>{notice}</span>
        {reloadNeeded && sessionId && (
          <button type="button" disabled={busy} onClick={() => void action(reloadCurrentSession)}>
            {t("skills.reloadSession")}
          </button>
        )}
      </div>
    )}
    <div className={styles.body} role="tabpanel" id="skills-panel" aria-labelledby={`skills-tab-${tab}`}>
      {!embedded && <CapabilityPrimer current="skill" />}
      {loading ? <p role="status">{t("skills.loading")}</p> : tab === "discover" ? (
        <SkillDiscovery
          sources={sources}
          installed={skills}
          managedInstalls={managedInstalls}
          updates={updates}
          cwd={effectiveCwd}
          onInstalled={async () => { await loadSkills(); setNotice(t("skills.reload")); setReloadNeeded(true); }}
          onUpdated={handleDiscoverUpdated}
          onCheckUpdate={checkInstall}
          onConfigureSource={configureSource}
        />
      ) : tab === "sources" ? <SkillSources sources={sources} onChanged={loadSources} initialSourceId={sourceEditor}/> : <>
        <div className={styles.toolbar}>
          <button type="button" disabled={busy} onClick={() => void action(async () => { await checkInstall(); })}>{busy ? t("skills.busy") : t("skills.check")}</button>
          {updatableSkills.length > 0 && (
            <button type="button" className={styles.primary} disabled={busy} onClick={() => void action(updateAll)}>
              {t("skills.updateAll", { count: updatableSkills.length })}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void action(loadSkills)}>{t("skills.refresh")}</button>
        </div>
        {!skills.length && <p className={styles.muted}>{t("skills.empty")}</p>}
        {diagnostics.map((diagnostic, index) => <p className={styles.muted} key={index}>{diagnostic.message} {diagnostic.path}</p>)}
        <div className={styles.grid}>{skills.map(skill => {
          const install = skill.install;
          const status = install ? updates[skillUpdateKey(install)] : undefined;
          const scope = install?.scope || (skill.sourceInfo?.scope === "project" ? "project" : "global");
          const url = install?.sourceUrl || install?.skillsShUrl;
          const currentVersion = formatSkillVersion(status?.currentVersion ?? install?.versionHash);
          const latestVersion = formatSkillVersion(status?.latestVersion);
          const showVersionDiff = status?.state === "update-available" && currentVersion && latestVersion && currentVersion !== latestVersion;
          const canCheck = Boolean(install && (install.canCheckForUpdates || install.sourceType === "piora"));
          return <section key={skill.filePath} className={`${styles.card} ${styles.installedCard}`}>
            <div className={styles.installedHeading}>
              <div className={styles.installedTitleRow}>
                <h3>{skill.name}</h3>
                {currentVersion && !showVersionDiff && (
                  <span className={styles.badge} title={status?.currentVersion ?? install?.versionHash}>{currentVersion}</span>
                )}
                {showVersionDiff && (
                  <span className={`${styles.badge} ${styles.updateBadge}`} title={`${status?.currentVersion ?? install?.versionHash} -> ${status?.latestVersion}`}>
                    {currentVersion} → {latestVersion}
                  </span>
                )}
                {status?.state === "update-available" && (
                  <span className={`${styles.badge} ${styles.updateBadge}`}>{t("skills.update-available")}</span>
                )}
                {status?.state === "up-to-date" && (
                  <span className={styles.badge}>{t("skills.up-to-date")}</span>
                )}
                {install?.pinned && (
                  <span className={styles.badge}>{t("skills.pinned")}</span>
                )}
              </div>
              <div className={styles.skillScope}>
                <AliIcon name={scope === "project" ? "folder" : "earth"} size={15} strokeWidth={1.7} />
                <span>{t(`skills.${scope}`)}</span>
                {install && <span>{install.source}</span>}
              </div>
              {(canCheck || status?.state === "update-available" || status?.state === "error" || status?.localModified) && (
                <div className={styles.installedActions}>
                  {(status?.state === "update-available" || (status?.localModified && status.state === "up-to-date")) && !install?.pinned && (
                    <button
                      type="button"
                      className={status.localModified ? styles.overwrite : styles.primary}
                      disabled={busy}
                      onClick={() => void action(() => updateOne(skill))}
                    >
                      {t(status.localModified ? "skills.overwrite" : "skills.update")}
                    </button>
                  )}
                  {canCheck && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void action(async () => { await checkInstall(install); })}
                    >
                      {t("skills.check")}
                    </button>
                  )}
                  {status?.localModified && <span className={styles.warning}>{t("skills.localModified")}</span>}
                  {status?.state === "error" && (
                    <span className={styles.error}>
                      {t("skills.error")}{status.message ? ` · ${status.message}` : ""}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className={styles.invocationSwitch}><SettingsSwitch checked={!skill.disableModelInvocation} disabled={busy}
              label={`${skill.name} · ${t("skills.enableSkill")}`} onToggle={() => void action(async () => {
                await skillsRequest("", { filePath: skill.filePath, disableModelInvocation: !skill.disableModelInvocation }, "PATCH");
                await loadSkills();
                setNotice(t("skills.reload"));
                setReloadNeeded(true);
              })} /></div>
            <details className={styles.installedDetails}>
            <summary aria-label={`${skill.name} · ${t("skills.detail")}`} title={t("skills.detail")}><AliIcon name="chevron-right" size={16} strokeWidth={1.7} /></summary>
            <p>{skill.description}</p>
            <p className={styles.muted}>{t("skills.path")}: {skill.filePath}</p>{install?.versionHash && <p className={styles.muted}>{t("skills.version")}: {install.versionHash}</p>}{install?.pinned && <p className={styles.muted}>{t("skills.pinned")}</p>}
            {skills.some(s => s.name === skill.name && s.filePath !== skill.filePath) && <p className={styles.muted}>{t("skills.shadow")}</p>}
            {url && /^https?:\/\//.test(url) && <p><a href={url} target="_blank" rel="noreferrer">{t("skills.original")}</a></p>}
            {status && <p className={status.state === "error" ? styles.error : styles.muted}>{t(status.state === "unsupported" ? "skills.updateUnsupported" : `skills.${status.state}`)}{status.message ? ` · ${status.message}` : ""}</p>}
            </details>
          </section>;
        })}</div>
      </>}
    </div>
  </div>;
  return embedded ? content : <div className={styles.backdrop} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>{content}</div>;
}
