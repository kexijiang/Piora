"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useSSHSession } from "@/hooks/useSSHSession";
import type { SSHSessionSummary } from "@/lib/ssh/types";
import { AliIcon } from "../../AliIcon";
import { TerminalSurface, type TerminalSurfaceHandle } from "../TerminalSurface";
import { belongsToScope, type TerminalAction } from "./useSSHTabs";
import { workbenchCopy } from "./workbench-copy";
import styles from "./SSHWorkbench.module.css";

interface Props {
  scope: string;
  session: SSHSessionSummary;
  label: string;
  active: boolean;
  pending?: TerminalAction;
  maximize: () => void;
  maximized: boolean;
  activate: () => void;
  act: (action: TerminalAction) => void;
}

export function SSHTerminalPane({ scope, session, label, active, pending, maximize, maximized, activate, act }: Props) {
  const { locale, t } = useI18n();
  const copy = workbenchCopy[locale];
  const { snapshot, restoring, restoreError, retryRestore, streamReady, streamError, subscribe } = useSSHSession(scope, session.id);
  const terminal = useRef<TerminalSurfaceHandle>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dismissed, setDismissed] = useState("");
  useEffect(() => { setDismissed(""); }, [snapshot?.notice, streamError]);
  const hideSearch = () => { setQuery(null); terminal.current?.search(""); terminal.current?.focus(); };
  if (restoring) return <div className={styles.state} role="status">{t("ssh.restoring")}</div>;
  if (restoreError || !snapshot) return <div className={styles.state} role="alert">
    {t("ssh.restoreError")}<button className={styles.btn} onClick={retryRestore}>{t("ssh.retry")}</button>
  </div>;
  if (snapshot.id !== session.id || !belongsToScope(snapshot, scope)) return <div className={styles.state}>{t("ssh.linkedOther")}</div>;

  const linked = snapshot.mode === "agent-controlled";
  const locked = !!pending || snapshot.busy || !!snapshot.transfers || !streamReady;
  const live = snapshot.connected && streamReady;
  const notice = snapshot.notice ? copy[snapshot.notice] : "";
  const message = [notice, streamError].filter(Boolean).join(" ");
  const status = t(!streamReady ? "ssh.syncing" : snapshot.connected ? "ssh.connected" : "ssh.offline");
  const identity = `${snapshot.username}@${snapshot.host}:${snapshot.port}`;
  const cwd = snapshot.cwd === "." ? t("ssh.cwdUnknown") : snapshot.cwd;
  const zoomLabel = maximized ? copy.restore : copy.maximize;

  return <section className={styles.pane} data-active={active} aria-label={`${t("ssh.terminal")} · ${label}`}
    onPointerDownCapture={activate} onFocusCapture={activate}>
    <header className={styles.paneHead}>
      <span className={styles.dot} data-ready={live} title={status} aria-label={status} role="img" />
      <strong title={identity}>{snapshot.username}@{label}</strong>
      <button className={styles.icon} title={t("ssh.find")} aria-label={t("ssh.find")} aria-expanded={query !== null}
        onClick={() => query === null ? setQuery("") : hideSearch()}><AliIcon name="search" size={15} /></button>
      <button className={styles.icon} title={t("ssh.clear")} aria-label={t("ssh.clear")} disabled={!!pending} onClick={() => act("clear")}><AliIcon name="broom" size={15} /></button>
      <button className={styles.icon} title={zoomLabel} aria-label={zoomLabel} onClick={maximize}><AliIcon name={maximized ? "fullscreen-exit" : "fullscreen"} size={15} /></button>
    </header>
    {query !== null && <form className={styles.search} onSubmit={e => { e.preventDefault(); terminal.current?.search(query); }}
      onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); hideSearch(); }
        if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); terminal.current?.search(query, true); }
      }}>
      <input autoFocus aria-label={t("ssh.find")} placeholder={t("ssh.findPlaceholder")} value={query}
        onChange={e => { setQuery(e.target.value); terminal.current?.search(e.target.value); }} />
      <button type="button" className={styles.icon} aria-label={t("ssh.previous")} title={t("ssh.previous")} onClick={() => terminal.current?.search(query, true)}><AliIcon name="arrowup" size={14} /></button>
      <button className={styles.icon} aria-label={t("ssh.next")} title={t("ssh.next")}><AliIcon name="arrowdown" size={14} /></button>
      <button type="button" className={styles.icon} aria-label={t("ssh.closeFind")} title={t("ssh.closeFind")} onClick={hideSearch}><AliIcon name="close" size={14} /></button>
    </form>}
    {(error || (message && message !== dismissed) || !live) && <div className={styles.message} role="status">
      <span>{error || (!streamReady ? status : message || t("ssh.offlineHint"))}</span>
      {(error || live) && <button className={styles.icon} aria-label={copy.dismiss} onClick={() => {
        if (error) setError("");
        else setDismissed(message);
      }}><AliIcon name="close" size={14} /></button>}
      {!snapshot.connected && <button className={styles.control} disabled={!streamReady || !!pending}
        onClick={() => { setError(""); act("start"); }}><AliIcon name="reload" size={13} />{t(pending === "start" ? "ssh.connecting" : "ssh.reconnect")}</button>}
    </div>}
    <div className={styles.surface}>
      <TerminalSurface ref={terminal} terminalId={snapshot.id} transport="ssh" cwd="." sshScope={scope}
        subscribeToSSH={subscribe} inputEnabled={live && !snapshot.busy && !linked && (!pending || pending === "clear" || pending === "duplicate")} onError={setError} />
    </div>
    <footer className={styles.paneFoot}>
      <span className={styles.owner} data-linked={linked}>
        <AliIcon name={linked ? "brain" : "keyboard"} size={14} />
        {snapshot.busy ? (linked ? t("ssh.executing") : copy.running) : linked ? copy.owned : copy.manual}
      </span>
      <span className={styles.cwd} title={cwd}>{snapshot.transfers ? copy.transfer : cwd}</span>
      {snapshot.busy ? <button className={styles.stop} disabled={!!pending} onClick={() => { setDismissed(""); act("stop"); }}>
        <AliIcon name="stop" size={13} />{pending === "stop" ? copy.stop : t("ssh.stop")}
      </button> : scope !== "manual" && <button className={styles.control} disabled={locked || (!linked && !live)}
        title={snapshot.transfers ? copy.transfer : linked ? copy.manualHint : copy.linkHint}
        onClick={() => act(linked ? "manual" : "link")}>{linked ? copy.take : copy.ai}</button>}
      {live && <button className={styles.icon} title={t("ssh.disconnect")} aria-label={t("ssh.disconnect")}
        disabled={locked} onClick={() => act("close")}><AliIcon name="power" size={14} /></button>}
    </footer>
  </section>;
}
