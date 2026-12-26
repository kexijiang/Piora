"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SkillUpdateResult } from "@/lib/api-types";
import { sources, type Capability, type CapabilityAction, type CapabilityKind, type Catalog } from "@/lib/capabilities/catalog";
import { capabilityRequest } from "@/lib/capabilities/actions";
import type { SettingsKey } from "@/lib/settings-search";
import styles from "./CapabilityCenter.module.css";

interface Props {
  cwd?: string;
  sessionId?: string;
  onManage: (key: SettingsKey) => void;
}

const keyOf = (entry: Capability) => JSON.stringify([entry.kind, entry.scope, entry.ref ?? entry.name]);
const kinds: CapabilityKind[] = [...sources, "knowledge"];

export function CapabilityCenter({ cwd, sessionId, onManage }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CapabilityKind | "all">("all");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [updates, setUpdates] = useState<Record<string, SkillUpdateResult>>({});

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (cwd) params.set("cwd", cwd);
    if (sessionId) params.set("sessionId", sessionId);
    setBusy(true);
    setError(false);
    setUpdates({});
    void fetch("/api/capabilities?" + params, { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("catalog");
        return response.json() as Promise<Catalog>;
      }).then(data => {
        if (!controller.signal.aborted) setCatalog(data);
      }).catch(() => {
        if (!controller.signal.aborted) { setError(true); setCatalog(undefined); }
      }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [cwd, sessionId, revision]);

  const label = (entry: Capability, action: CapabilityAction) =>
    t("capCenter." + (action === "toggle" ? entry.enabled ? "disable" : "enable" : action));
  async function apply(entry: Capability, action: CapabilityAction) {
    if (!catalog || busy) return;
    if (action !== "check" && !window.confirm(t("capCenter.confirm", { name: entry.name, action: label(entry, action) }))) return;
    setBusy(true);
    setError(false);
    try {
      const { path, init } = capabilityRequest(entry, action, catalog, cwd);
      const response = await fetch(path, init);
      if (!response.ok) throw new Error("management");
      if (action === "check") {
        const { updates: results } = await response.json() as { updates: SkillUpdateResult[] };
        const update = results.find(item => item.package === entry.package && item.scope === entry.scope);
        if (!update) throw new Error("update");
        setUpdates(current => ({ ...current, [keyOf(entry)]: update }));
      } else {
        if (entry.kind === "tools") {
          const { projectRoot, capabilities } = await response.json();
          window.dispatchEvent(new CustomEvent("piora:project-tools-changed", { detail: { projectRoot, capabilities } }));
        } else if (entry.kind === "extensions" || entry.kind === "plugins" || entry.kind === "skills") {
          window.dispatchEvent(new Event("piora:extensions-changed"));
        }
        setRevision(value => value + 1);
      }
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  const matches = (catalog?.items ?? []).filter(item =>
    (filter === "all" || item.kind === filter) &&
    [item.name, t("capCenter." + item.kind), t("capCenter." + item.scope)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section className={styles.center} data-settings-id="capabilities" aria-busy={busy}>
    <h2>{t("capCenter.title")}</h2>
    <p>{t("capCenter.desc")}</p>
    <div className={styles.controls}>
      <input type="search" aria-label={t("capCenter.search")} placeholder={t("capCenter.search")}
        value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label={t("capCenter.title")} value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
        <option value="all">{t("capCenter.all")} ({catalog?.items.length ?? 0})</option>
        {kinds.map(kind => <option value={kind} key={kind}>{t("capCenter." + kind)} ({catalog?.items.filter(item => item.kind === kind).length ?? 0})</option>)}
      </select>
      <button type="button" disabled={busy} onClick={() => setRevision(v => v + 1)}>{t("capCenter.health")}</button>
    </div>
    <p>{t("capCenter.help")}</p>
    {!cwd && <p>{t("capCenter.permission")}</p>}
    {busy && <p role="status">{t("capCenter.refresh")}</p>}
    {error && <p role="alert">{t("capCenter.error")}</p>}
    {!!catalog?.failed.length && <p role="alert">{t("capCenter.missing", { names: catalog.failed.map(s => t("capCenter." + s)).join(", ") })}</p>}
    {catalog && !busy && !matches.length && <p>{t("capCenter.empty")}</p>}
    <ul className={styles.list}>{matches.map((entry, index) => {
      const update = updates[keyOf(entry)];
      const actions = [...entry.actions];
      if (update?.state === "update-available" && !update.localModified) actions.push("upgrade");
      const destination = entry.kind === "mcp" || entry.kind === "knowledge" ? "tools" : entry.kind;
      const version = update?.currentVersion ?? entry.version;
      return <li key={keyOf(entry) + index}>
        <div className={styles.info}>
          <strong>{entry.name}</strong>
          <span>{t("capCenter." + entry.kind)} · {t("capCenter." + entry.scope)} · {t(entry.enabled ? "capCenter.enabled" : "capCenter.disabled")}</span>
          {version && <span>{t("capCenter.installed", { version })}</span>}
          {update?.latestVersion && <span>{t("capCenter.latest", { version: update.latestVersion })}</span>}
          {update?.state === "up-to-date" && <span>{t("capCenter.current")}</span>}
          {(update?.localModified || update?.state === "unsupported" || update?.state === "error") && <span>{t("capCenter.upgradeCheck")}</span>}
        </div>
        <span className={styles.health} data-health={entry.health}>{t("capCenter." + entry.health)}</span>
        <div className={styles.actions}>
          {actions.map(action => <button key={action} type="button" disabled={busy}
            onClick={() => void apply(entry, action)}>{label(entry, action)}</button>)}
          <button type="button" onClick={() => onManage(destination)}>{t("capCenter.manage")}</button>
        </div>
      </li>;
    })}</ul>
  </section>;
}
