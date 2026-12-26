"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useAnchoredMenuPosition } from "@/hooks/useAnchoredMenuPosition";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { PermissionMode, ToolPermissionState } from "@/lib/tool-permission-policy";
import { useToolApprovalSettings } from "@/hooks/useToolApprovalSettings";
import styles from "./ToolPermissionControl.module.css";

// Keep legacy ask records readable without offering the compatibility mode for new selections.
const SELECTABLE_MODES = ["auto", "review", "full"] as const satisfies readonly PermissionMode[];

export function ToolPermissionControl({ state, saving, onChange }: {
  state: ToolPermissionState | null; saving?: boolean; onChange: (mode: PermissionMode) => void;
}) {
  const { t } = useI18n();
  const { enabled, ready } = useToolApprovalSettings();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const disabled = !state || saving;
  const position = useAnchoredMenuPosition(trigger, open && ready && enabled && !disabled, 300);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!open || !element) return;
    // Reflowing the descriptions can move focus even if the trigger's size is unchanged.
    const observer = new ResizeObserver(() => {
      element.querySelector("button:focus")?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(element);
    for (const row of element.children) observer.observe(row);
    return () => observer.disconnect();
  }, [open, enabled, ready, disabled]);
  useEffect(() => {
    if (!open || !ready || !enabled) return;
    (panel.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel.current?.querySelector<HTMLElement>('button'))?.focus();
    const close = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [open, ready, enabled]);
  if (!ready || !enabled) return null;
  return <>
  <button ref={trigger} type="button" data-permission-trigger
    className={`model-settings-trigger ${styles.control}${open ? " is-open" : ""}${state?.mode === "full" && !state.legacy ? ` ${styles.full}` : ""}`}
    aria-label={t("permission.label")} aria-haspopup="menu" aria-expanded={open && !disabled} aria-controls={open ? id : undefined}
    disabled={disabled} title={t(state?.legacy ? "permission.legacyHelp" : `permission.${state?.mode ?? "auto"}Help`)}
    onClick={() => setOpen(!open)}>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Z" /></svg>
    <span className="model-settings-trigger-label">{t(!state ? "permission.loading" : state.legacy ? "permission.legacy" : `permission.${state.mode}`)}</span>
  </button>
  {open && !disabled && createPortal(<div ref={panel} id={id} role="menu" aria-label={t("permission.label")}
    className={`model-settings-popover ${styles.menu}`} style={{position: "fixed", ...position}}
    onKeyDown={event => {
      if (event.key === "Tab") { setOpen(false); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const options = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>("button"));
      const current = options.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      options[next]?.focus();
    }}>
    <p className={styles.legacy}>{t("permission.rememberHelp")}</p>
    {state?.legacy && <p className={styles.legacy}>{t("permission.legacyHelp")}</p>}
    {SELECTABLE_MODES.map(mode => <button key={mode} type="button" role="menuitemradio" data-mode={mode}
      aria-checked={!state?.legacy && state?.mode === mode}
      className={`model-settings-row ${styles.option}${mode === "full" ? ` ${styles.full}` : ""}`}
      onClick={() => { setOpen(false); trigger.current?.focus(); onChange(mode); }}>
      <span className={styles.copy}><span>{t(`permission.${mode}`)}</span><small>{t(`permission.${mode}Help`)}</small></span>
      <span className={styles.check} aria-hidden="true">{!state?.legacy && state?.mode === mode ? "✓" : ""}</span>
    </button>)}
  </div>, document.body)}
  </>;
}
