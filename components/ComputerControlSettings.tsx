"use client";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { SettingsDisclosure, SettingsRow, SettingsSection } from "./settings/SettingsPrimitives";
import styles from "./settings/SettingsPrimitives.module.css";

export function ComputerControlSettings({ onConnected }: { onConnected?: () => Promise<void> }) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<string>();
  const [state, setState] = useState<{ supported: boolean; connected: boolean; stopped: boolean; selected: string; claimed?: boolean; backend: string; error?: string;
    uia?: { available: boolean; connected: boolean; version: string }; windowsMcp?: { connected: boolean; version: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  useEffect(() => {
    if (!window.piDesktop) return;
    let disposed = false;
    const refresh = () => { if (document.hidden) return; const id = requestId.current; void fetch("/api/computer").then(async (response) => {
      if (!response.ok) throw new Error(t("computer.connectionError"));
      const value = await response.json();
      if (!disposed && id === requestId.current) setState(value);
    }).catch((reason) => { if (!disposed && id === requestId.current) setError(String(reason)); }); };
    refresh();
    const timer = window.setInterval(refresh, 3_000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [t]);
  async function action(value: "connect" | "stop") {
    const id = ++requestId.current;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/computer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: value, backend: choice ?? state?.selected }) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error ?? t("computer.connectionError"));
      if (id === requestId.current) {
        setState(next);
        setChoice(undefined);
        if (value === "connect") await onConnected?.();
      }
    } catch (reason) { if (id === requestId.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (id === requestId.current) setBusy(false); }
  }
  return <SettingsSection title={t("computer.title")}>
    <SettingsRow title={<span role="status">{t(!state?.supported ? "computer.desktopOnly" : state.stopped ? "computer.stopped" : state.connected ? "computer.connected" : "computer.disconnected")}</span>}
      description={state?.supported && <span role="status">{state.selected !== "legacy" ? state.backend : <>{t("computer.uiaStatus")} · {state.uia?.connected ? t("computer.connected") : state.uia?.available ? t("computer.disconnected") : t("computer.missing")} · Windows-MCP · {state.windowsMcp?.connected ? t("computer.connected") : t("computer.disconnected")}</>}</span>}>
      <select className={styles.button} aria-label={t("computer.backend")} value={choice ?? state?.selected ?? "native"} disabled={busy || !state?.supported || state.claimed} onChange={e => setChoice(e.target.value)}>
        <option value="native">Piora Native</option>
        <option value="dsh">DeepSeek Harness</option>
        <option value="legacy">Windows-MCP + winapp</option>
      </select>
      <button type="button" className={styles.button} disabled={busy || !state?.supported || state.claimed} onClick={() => void action("connect")}>{t(busy ? "computer.connecting" : state?.stopped ? "computer.resume" : "computer.connect")}</button>
      <button type="button" className={styles.button} disabled={!state?.supported} onClick={() => void action("stop")}>{t("computer.stop")}</button>
    </SettingsRow>
    {error && <p className={styles.statusError} role="alert">{error}</p>}
    <SettingsDisclosure summary={t("computer.description")}><span>{t("computer.setup")}</span></SettingsDisclosure>
  </SettingsSection>;
}
