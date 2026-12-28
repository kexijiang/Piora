"use client";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useAnchoredMenuPosition } from "@/hooks/useAnchoredMenuPosition";
import { chooseReply, replySpanKey, type ReplyDraft, type ReplySpan } from "@/lib/reply-draft";
import { REPLY_MAX_OPTIONS, type ReplyGroup, type ReplyOption, type ReplyResult } from "@/lib/reply-suggestions";
import styles from "./ReplySuggestionBar.module.css";

interface Props { sourceKey: string; result?: ReplyResult; error?: string; loading?: boolean; retried?: boolean; retry?: () => void; draft: ReplyDraft; onChange: (draft: ReplyDraft, caret?: number) => void; preview?: boolean }
export function replyErrorKey(error: string) { return `reply.error.${["model_unavailable", "invalid_settings", "timeout", "invalid_output", "network_error", "busy", "stale_source"].includes(error) ? error : "provider_error"}`; }
export function ReplySuggestionBar(props: Props) {
  // Remount presentation state for every source/config while keeping the parent-owned draft intact.
  return <ReplyChoices key={props.sourceKey} {...props} />;
}
function ReplyChoices({ sourceKey, result, error, loading, retried, retry, preview, draft, onChange }: Props) {
  const { t } = useI18n();
  const [conflict, setConflict] = useState<{ span: ReplySpan; group: ReplyGroup; option: ReplyOption } | null>(null);
  const pointer = useRef(false);
  const row = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [visible, setVisible] = useState(REPLY_MAX_OPTIONS);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const keyboardOpened = useRef(false);
  const position = useAnchoredMenuPosition(moreButton, menuOpen, 304, 280, visible);
  useLayoutEffect(() => {
    const popup = menu.current;
    if (!position || !keyboardOpened.current || !popup?.matches(":popover-open")) return;
    // A previously hidden choice can move to the inline row while the menu is open.
    const focused = popup.querySelector("button:focus");
    if (focused) focused.scrollIntoView({ block: "nearest" });
    else if (document.activeElement === document.body || document.activeElement === moreButton.current) {
      popup.querySelector("button")?.focus();
    }
  }, [position, visible]);
  useLayoutEffect(() => {
    const holder = row.current, labels = measure.current;
    if (!holder || !labels) return;
    const fit = () => {
      const nodes = Array.from(labels.children);
      const more = nodes.pop()!;
      const gap = parseFloat(getComputedStyle(holder).columnGap) || 0;
      let width = 0, count = 0;
      for (const label of nodes.slice(0, REPLY_MAX_OPTIONS)) {
        width += label.getBoundingClientRect().width + (count ? gap : 0);
        const reserve = count + 1 === nodes.length ? 0 : gap + more.getBoundingClientRect().width;
        if (width + reserve > holder.clientWidth) break;
        count++;
      }
      setVisible(count);
      if (count === nodes.length) setMenuOpen(false);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(holder);
    observer.observe(labels);
    return () => observer.disconnect();
  }, [result, error, loading, t]);
  const currentConflict = conflict && draft.spans.find((s) => s.key === conflict.span.key);
  const choose = (group: ReplyGroup, option: ReplyOption, mouse = false, force = false) => {
    const next = chooseReply(draft, sourceKey, group, option, force);
    if (next.conflict) { setConflict({ span: next.conflict, group, option }); return; }
    setConflict(null); onChange(next.draft, mouse ? next.caret : undefined);
  };
  if (loading) return preview ? null : <div className={styles.extractionStatus} role="status" aria-busy="true">
    {t(retried ? "reply.retrying" : "reply.extracting")}
  </div>;
  if (error || (retried && result?.groups.length === 0)) return preview ? null : <div className={styles.extractionStatus} role="status">
    <span>{t(error ? replyErrorKey(error) : "reply.empty")}</span>
    {retry && <button type="button" className={styles.action} onClick={retry}>{t("reply.retry")}</button>}
  </div>;
  if (!result?.groups.length) return null;
  const choices = result.groups.flatMap((group) => group.options.map((option) => ({ group, option })));
  const renderChoice = ({ group, option }: typeof choices[number], index: number) => {
        const checked = draft.spans.some((s) => s.key === replySpanKey(sourceKey, option));
        return <button type="button" key={option.id} className={styles.chip} aria-pressed={checked}
          title={option.insertText}
          onPointerDown={(event) => { pointer.current = event.pointerType === "mouse"; }}
          onClick={(event) => { menu.current?.hidePopover(); choose(group, option, event.detail > 0 && pointer.current); pointer.current = false; }}
          onKeyDown={(event) => {
            pointer.current = false;
            if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const count = event.currentTarget.parentElement!.childElementCount;
            const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : (index + (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1) + count) % count;
            (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
          }}>
          {option.label}
        </button>;
  };
  const moreLabel = t("reply.more", { count: choices.length - visible });
  return <section className={styles.bar} aria-label={t("reply.title")}>
    <div className={styles.measure} aria-hidden="true"><div ref={measure}>
      {choices.map(({ option }) => <span key={option.id} className={styles.chip}>{option.label}</span>)}
      <span className={styles.chip}>{t("reply.more", { count: choices.length })}</span>
    </div></div>
    <div className={styles.options} ref={row}>
      {choices.slice(0, visible).map(renderChoice)}
      {visible < choices.length && <button type="button" ref={moreButton} className={styles.chip} popoverTarget={menuId}
        onClick={event => { keyboardOpened.current = event.detail === 0; }}>{moreLabel}</button>}
    </div>
    {visible < choices.length && <div ref={menu} id={menuId} popover="auto" className={styles.menu}
      onToggle={event => setMenuOpen(event.currentTarget.matches(":popover-open"))}
      style={position ?? { visibility: "hidden" }}>
      {choices.slice(visible).map(renderChoice)}
    </div>}
    {conflict && currentConflict && <div className={styles.conflict} role="alert">
      <strong>{t("reply.edited")}</strong><p>{draft.value.slice(currentConflict.start, currentConflict.end)}</p>
      {currentConflict.optionId !== conflict.option.id && <><span>{t("reply.replacement")}</span><p>{conflict.option.insertText}</p></>}
      <div className={styles.actions}><button type="button" className={styles.action} onClick={() => setConflict(null)}>{t("reply.keep")}</button><button type="button" className={styles.action} onClick={() => choose(conflict.group, conflict.option, false, true)}>{t(currentConflict.optionId === conflict.option.id ? "reply.remove" : "reply.replace")}</button></div>
    </div>}
  </section>;
}
