"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { useI18n } from "@/hooks/useI18n";
import { sendAgentCommand } from "@/lib/agent-client";
import type { ExtensionInventoryItem, ExtensionsResponse } from "@/lib/api-types";
import { AliIcon } from "./AliIcon";
import { CapabilityPrimer } from "./CapabilityPrimer";
import { ComputerControlSettings } from "./ComputerControlSettings";
import { SettingsDisclosure, SettingsPage, SettingsRow, SettingsSection, SettingsSwitch } from "./settings/SettingsPrimitives";
import styles from "./settings/SettingsPrimitives.module.css";
import pageStyles from "./settings/EmbeddedSettingsPage.module.css";

interface Props {
  cwd: string;
  sessionId?: string | null;
  onReloaded?: () => void;
}

export function ExtensionsConfig({ cwd, sessionId, onReloaded }: Props) {
  const { t } = useI18n();
  const [data, setData] = useState<ExtensionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/extensions?cwd=${encodeURIComponent(cwd)}`);
      const next = await response.json() as ExtensionsResponse & { error?: string };
      if (!response.ok || next.error) throw new Error(next.error ?? `HTTP ${response.status}`);
      setData(next);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const extensions = data?.extensions ?? [];
    return [
      { key: "builtIn", label: t("extensions.builtIn"), items: extensions.filter((item) => item.builtIn) },
      { key: "project", label: t("extensions.project"), items: extensions.filter((item) => !item.builtIn && item.origin !== "package" && item.scope === "project") },
      { key: "user", label: t("extensions.user"), items: extensions.filter((item) => !item.builtIn && item.origin !== "package" && item.scope === "user") },
      { key: "package", label: t("extensions.package"), items: extensions.filter((item) => !item.builtIn && item.origin === "package") },
      { key: "temporary", label: t("extensions.installed"), items: extensions.filter((item) => !item.builtIn && item.origin !== "package" && item.scope === "temporary") },
    ].filter((group) => group.items.length > 0);
  }, [data?.extensions, t]);

  const applyChanges = useCallback(async () => {
    window.dispatchEvent(new Event("piora:extensions-changed"));
    if (!sessionId) {
      setMessage(t("extensions.appliedNextSession"));
      return;
    }
    try {
      await sendAgentCommand(sessionId, { type: "restart_extensions" });
      onReloaded?.();
      setMessage(t("extensions.applied"));
    } catch {
      setMessage(t("extensions.reloadPending"));
    }
  }, [onReloaded, sessionId, t]);

  const toggle = useCallback(async (extension: ExtensionInventoryItem) => {
    const enabled = !extension.enabled;
    setBusyId(extension.id);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/extensions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, id: extension.id, enabled }),
      });
      const next = await response.json() as ExtensionsResponse & { error?: string };
      if (!response.ok || next.error) throw new Error(next.error ?? `HTTP ${response.status}`);
      setData(next);
      await applyChanges();
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : String(toggleError));
    } finally {
      setBusyId(null);
    }
  }, [cwd, applyChanges]);

  return (
    <div className={pageStyles.scroll}>
      <SettingsPage title={t("extensions.title")} actions={
        <button className={styles.button} type="button" onClick={() => void load()} disabled={loading || busyId !== null}>
          <AliIcon name="reload" size={14} strokeWidth={1.7} />{t("i18n.refresh")}
        </button>
      }>
        <SettingsSection>
          <SettingsDisclosure summary={t("capabilities.heading")}>
            <CapabilityPrimer current="extension" />
          </SettingsDisclosure>
        </SettingsSection>
        <ComputerControlSettings onConnected={async () => {
          if (!data?.extensions.find(item => item.id === "piora:computer")?.enabled) {
            await load();
            await applyChanges();
          }
        }} />
        {error && <div role="alert" className={styles.statusError}>{error}</div>}
        {message && <div role="status" className={styles.statusText}>{message}</div>}
        {loading && !data ? <div role="status">{t("extensions.loading")}</div>
          : groups.length === 0 ? <div>{t("extensions.empty")}</div>
          : groups.map((group) => (
            <SettingsSection key={group.key} title={group.label}>
              {group.items.map((extension) => (
                <ExtensionRow key={extension.id} extension={extension} busy={busyId === extension.id}
                  disabled={busyId !== null} onToggle={() => void toggle(extension)} />
              ))}
            </SettingsSection>
          ))}
        {data?.diagnostics.length ? (
          <SettingsDisclosure summary={data.diagnostics.length + " " + t("extensions.diagnostics")}>
            <ul>{data.diagnostics.map((diagnostic) => <li key={diagnostic.path + ":" + diagnostic.error}>{diagnostic.path} · {diagnostic.error}</li>)}</ul>
          </SettingsDisclosure>
        ) : null}
      </SettingsPage>
    </div>
  );
}

function ExtensionRow({ extension, busy, disabled, onToggle }: {
  extension: ExtensionInventoryItem;
  busy: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const state = t(busy ? "extensions.saving" : extension.required ? "extensions.required"
    : !extension.configurable ? "extensions.managedByPlugin" : extension.enabled ? "extensions.enabled" : "extensions.disabled");
  const details = [
    extension.source,
    extension.tools.length ? extension.tools.length + " " + t("extensions.tools") : "",
    extension.commands.length ? extension.commands.length + " " + t("extensions.commands") : "",
    extension.path,
  ].filter(Boolean).join(" · ");
  return (
    <SettingsRow title={extension.name} description={
      <span className={pageStyles.sourceDetail}>
        {extension.description && <span>{extension.description}</span>}
        <span>{details}</span>
      </span>
    }>
      <span className={pageStyles.controlNote}>{state}</span>
      <SettingsSwitch checked={extension.enabled} disabled={disabled || !extension.configurable}
        busy={busy} label={extension.name + ": " + state} onToggle={onToggle} />
    </SettingsRow>
  );
}
