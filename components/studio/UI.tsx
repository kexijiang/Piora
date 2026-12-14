"use client";
import { createContext, useContext, useId, useLayoutEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { AliIcon, type AliIconName } from "../AliIcon";
import type { AppIcon, RunState, Usage } from "@/lib/studio/types";
import { useStudio } from "./state";
import { appGlyph, localError, money, stateLabel } from "./labels";
import s from "./ui.module.css";

export { s };
export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "plain" | "danger" | "soft" | "normal";
  icon?: AliIconName;
  small?: boolean;
};
export function Button({ variant = "normal", icon, small, className, children, ...props }: ButtonProps) {
  return <button type="button" {...props} className={[s.button, s[variant], small && s.small, className].filter(Boolean).join(" ")}>
    {icon && <AliIcon name={icon} size={small ? 14 : 16} />}{children}
  </button>;
}
export function Action({ label, ...props }: ButtonProps & { label: string; icon: AliIconName }) {
  return <Button variant="plain" small {...props} aria-label={label} title={label} />;
}
// One decision at a time, even when Stop and Retry are next to each other.
// Never carry a confirmation into a different screen or back from chat.
type Choice = { id: string; prompt?: string };
const Confirmation = createContext<{
  choice?: Choice;
  choose: (next?: Choice) => void;
} | null>(null);
export function ConfirmationScope({ children }: { children: ReactNode }) {
  const { suspended } = useStudio();
  const [choice, choose] = useState<Choice>();
  useLayoutEffect(() => { if (suspended) choose(undefined); }, [suspended]);
  return <Confirmation.Provider value={{ choice, choose }}>{children}</Confirmation.Provider>;
}
export function Confirm({ prompt, onConfirm, confirmText, ...props }: ButtonProps & {
  prompt: string; onConfirm: () => void; confirmText?: string;
}) {
  const { c } = useStudio();
  const id = useId();
  const group = useContext(Confirmation);
  if (!group) throw new Error("Confirm requires a ConfirmationScope");
  const { choice, choose } = group;
  if (choice?.id !== id || choice.prompt !== prompt) {
    return <Button {...props} autoFocus={choice?.id === id && choice.prompt === undefined}
      onClick={() => choose({ id, prompt })} />;
  }
  const cancel = () => choose({ id });
  return <span className={s.confirm} role="group" aria-label={prompt} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }}>
    <span>{prompt}</span>
    <Button autoFocus small variant="plain" onClick={cancel}>{c("取消", "Cancel")}</Button>
    <Button small variant={props.variant === "danger" ? "danger" : "primary"} disabled={props.disabled}
      onClick={() => { choose(); onConfirm(); }}>{confirmText ?? c("确认", "Confirm")}</Button>
  </span>;
}
export function Glyph({ icon, large }: { icon: AppIcon; large?: boolean }) {
  return <span className={s.glyph} data-glyph={icon} data-big={large || undefined}>
    <AliIcon name={appGlyph[icon]} size={large ? 23 : 17} />
  </span>;
}
export function Title({ title, subtitle, actions, icon }: { title: string; subtitle?: ReactNode; actions?: ReactNode; icon?: AppIcon }) {
  return <header className={s.title}>
    {icon && <Glyph icon={icon} large />}
    <div className={s.grow}><h1>{title}</h1>{subtitle && <div className={s.hint}>{subtitle}</div>}</div>
    {actions && <div className={s.row}>{actions}</div>}
  </header>;
}
export function Heading({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return <div className={s.row}><h2 className={s.grow}>{children}</h2>{actions}</div>;
}
export function Empty({ icon, title, children, action }: { icon: AliIconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className={s.empty}>
    <AliIcon name={icon} size={25} />
    <h2>{title}</h2>
    {children && <div className={s.hint}>{children}</div>}
    {action}
  </div>;
}
export function Notice({ children, warning }: { children: ReactNode; warning?: boolean }) {
  return <div className={warning ? s.warning : s.notice}>
    <AliIcon name={warning ? "warning" : "info"} size={16} /><div className={s.grow}>{children}</div>
  </div>;
}
export function Problem({ error, retry }: { error?: string; retry?: () => void }) {
  const { c } = useStudio();
  return error ? <div role="alert" className={s.problem}>
    <AliIcon name="alert" size={16} />
    <span className={s.grow}>{localError(error, c)}</span>
    {retry && <Button small icon="reload" onClick={retry}>{c("重试", "Retry")}</Button>}
  </div> : null;
}
export function Loading() {
  const { c } = useStudio();
  return <div role="status" className={s.hint}>{c("正在读取…", "Loading…")}</div>;
}
export function Badge({ status }: { status: RunState | "done" | "skipped" }) {
  const { c } = useStudio();
  return <span className={s.badge} data-status={status}><i />{stateLabel(status, c)}</span>;
}
export function Cost({ usage }: { usage: Usage }) {
  const { c, lang } = useStudio();
  return <span className={s.meta}>{usage.model} · {usage.tokens ? usage.tokens.toLocaleString(lang) + " tokens" :
    c("用量未知", "Usage unavailable")}
    {usage.partialTokens && c("（部分）", " (partial)")}
    {usage.cost ? " · ≈" + money(usage.cost) : usage.partialCost ?
      c(" · 已知部分 ≈", " · Known subtotal ≈") + money(usage.partialCost) : ""}
  </span>;
}
export function Switcher<T extends string>({ items, value, onChange, label, disabled }: {
  items: readonly (readonly [T, ReactNode])[]; value: T; onChange: (value: T) => void; label: string; disabled?: boolean;
}) {
  return <div className={s.switcher} role="group" aria-label={label}>{items.map(([key, text]) =>
    <button key={key} type="button" disabled={disabled} aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>)}</div>;
}
export function Choice({ checked, onChange, children, disabled }: {
  checked: boolean; onChange: (value: boolean) => void; children: ReactNode; disabled?: boolean;
}) {
  return <label className={s.choice}>
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} disabled={disabled} />
    <span>{children}</span>
  </label>;
}
export function SearchBox({ placeholder, value, onChange }: { placeholder: string; value: string; onChange: (text: string) => void }) {
  const { c } = useStudio();
  return <label className={s.search}>
    <AliIcon name="search" size={15} />
    <input aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />
    {value && <Action label={c("清除", "Clear")} icon="close" onClick={() => onChange("")} />}
  </label>;
}
export function Pager({ page, change, more }: { page: number; change: (p: number) => void; more: boolean }) {
  const { c } = useStudio();
  return (page || more) ? <div className={s.row}>
    <Button small disabled={!page} onClick={() => change(page - 1)}>{c("上一页", "Previous")}</Button>
    <span className={s.meta}>{page + 1}</span>
    <Button small disabled={!more} onClick={() => change(page + 1)}>{c("下一页", "Next")}</Button>
  </div> : null;
}
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { toast, c } = useStudio();
  return <Button small icon="copy" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(c("已复制", "Copied"));
    } catch { toast(c("无法写入剪贴板，请手动复制。", "Select and copy the text manually.")); }
  }}>{label || c("复制", "Copy")}</Button>;
}
