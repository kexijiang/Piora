"use client";

/* The preview is an ephemeral object URL, never a Next Image cache entry. */
/* eslint-disable @next/next/no-img-element */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBrowserPreview } from "@/hooks/useBrowserPreview";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import { useLaboratorySettings } from "@/hooks/useLaboratorySettings";
import type { BrowserPreviewState } from "@/lib/browser/preview-contract";
import type { BrowserPreviewRow } from "@/lib/compact-chat-history";
import { browserAction } from "@/lib/tool-summary";
import { AliIcon } from "../AliIcon";
import { useVirtualRowToggle } from "../VirtualRowState";
import css from "./BrowserActivityCard.module.css";

type Scope = { surface: "chat" | "flow" | "history" | null; enabled: boolean; stop: () => void };
const PreviewContext = createContext<Scope | null>(null);

/** Outside the memoized history: settings and the canvas can hide a mounted chat. */
export function BrowserPreviewScope({ children, visible, running, flow, anchored, stop }: {
  children: ReactNode; visible: boolean; running: boolean; flow: boolean; anchored: boolean; stop: () => void;
}) {
  const surface = !visible || !running ? null : flow ? "flow" : anchored ? "history" : "chat";
  const { browserPreviewEnabled: enabled } = useLaboratorySettings();
  const value = useMemo<Scope>(() => ({ surface, stop, enabled }), [surface, stop, enabled]);
  return <PreviewContext.Provider value={value}>{children}</PreviewContext.Provider>;
}

function actionCount(t: ReturnType<typeof useI18n>["t"], count: number) {
  return count === 1 ? t("browserPreview.one") : t("browserPreview.count", { count });
}

export function BrowserActivityCard({ sessionId, row, onSteps }: {
  sessionId?: string; row: BrowserPreviewRow; onSteps: () => void;
}) {
  const scope = useContext(PreviewContext);
  const { t } = useI18n();
  if (row.active && scope && scope.surface !== "history") {
    return scope.surface === "chat" && sessionId
      ? <LivePreview key={sessionId} sessionId={sessionId} toolCallId={row.toolCallId} stop={scope.stop} />
      : <div className={css.slot} aria-hidden="true" />;
  }
  if (!row.steps || !scope?.enabled) return null;
  const label = row.failed ? "browserPreview.failed" : row.incomplete ? "browserPreview.incomplete" : "browserPreview.done";
  return <section className={css.summary} data-browser-preview="history">
    <AliIcon name="earth" size={16} />
    <span>{t(label)} · {actionCount(t, row.steps)}</span>
    <button type="button" data-browser-preview-steps onClick={onSteps}>{t("browserPreview.steps")}</button>
  </section>;
}

export function BrowserFlowPreview({ sessionId, toolCallId }: { sessionId?: string; toolCallId: string }) {
  const scope = useContext(PreviewContext);
  return scope?.surface === "flow" && sessionId
    ? <LivePreview key={toolCallId} sessionId={sessionId} toolCallId={toolCallId} currentOnly stop={scope.stop} /> : null;
}

function LivePreview({ sessionId, toolCallId, currentOnly = false, stop }: {
  sessionId: string; toolCallId: string; currentOnly?: boolean; stop: () => void;
}) {
  const { t } = useI18n();
  const slot = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [folded, setFolded] = useVirtualRowToggle("browser-preview-folded");
  const [hadFrame, setHadFrame] = useVirtualRowToggle("browser-preview-measured");
  const [dialog, setDialog] = useState<string | null>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    observer.observe(slot.current!);
    return () => observer.disconnect();
  }, []);
  const preview = useBrowserPreview({ sessionId, toolCallId, currentOnly, visible: true, busy: true,
    size: folded ? null : dialog ? "expanded" : inView ? "card" : null });
  const { activity, enabled, frameUrl, pending, error, takeOver, returnControl, reopen, retry } = preview;
  const bound = activity && activity.phase !== "private" && (!currentOnly || toolCallId === activity.toolCallId) ? activity : null;
  const ready = bound && enabled && !bound.showing && bound.canPreview;
  const enlarged = !!(bound && enabled && dialog === bound.previewId && (ready || bound.phase === "starting"));
  if (dialog && !enlarged) setDialog(null);
  const age = usePreviewAge(bound?.previewId);
  // A one-pixel placeholder keeps virtual measurements valid before the
  // runtime authorizes a page. Merely generating a tool call reveals nothing.
  if (!bound) return <div ref={slot} className={css.slot} aria-hidden="true" />;
  const { phase, showing } = bound;
  const human = phase === "human";
  const canTake = enabled && bound.canTakeOver && !human;
  const title = human ? t("browserPreview.controlled") : bound.action === "failed" ? t("browserPreview.failed")
    : phase === "active" || (phase === "starting" && bound.action) ? t(`browserPreview.${browserAction(bound.action)}`) : t(`browserPreview.${phase}`);
  const frame = ready && !folded && (inView || enlarged) ? frameUrl : null;
  // Retain the measured area, not its pixels, while offscreen or switching
  // frame sizes. Escape restores focus to the very same button.
  const showImage = !folded && enabled && (ready || phase === "starting") &&
    (enlarged || (age > 0 && (frame || (hadFrame && !error))));
  const subtitle = showing ? t("browserPreview.showing")
    : !currentOnly ? actionCount(t, bound.steps) : null;
  const issue = error === "take" ? t("browserPreview.takeFailed") : error === "return" ? t("browserPreview.returnFailed")
    : enabled && error ? t("browserPreview.unavailable") : null;
  const take = () => { setDialog(null); takeOver(); };
  return <div ref={slot} className={css.slot}>
    <section className={css.card} data-browser-preview={phase} aria-label={t("browserPreview.title")}>
      <div className={css.header}>
        <span className={css.icon}><AliIcon name="earth" size={19} /></span>
        <div className={css.text}>
          <strong role="status" aria-live="polite">{title}</strong>
          <div className={css.meta}>
            {bound.host && <bdi dir="ltr">{bound.host}</bdi>}
            {subtitle && <span>{subtitle}</span>}
            {bound.backend === "playwright" && phase !== "starting" && enabled && <span>{t("browserPreview.background")}</span>}
          </div>
        </div>
        <div className={css.controls}>
          {canTake && !enlarged && <button type="button" data-browser-preview-take className={css.action} disabled={pending} onClick={take}>{t("browserPreview.take")}</button>}
          {human && !showing && <button type="button" data-browser-preview-reopen disabled={pending} onClick={reopen}>{t("browserPreview.reopen")}</button>}
          {human && <button type="button" data-browser-preview-return className={css.action} disabled={pending} onClick={returnControl}>{t("browserPreview.return")}</button>}
          {ready && <button type="button" data-browser-preview-toggle aria-expanded={!folded}
            aria-label={t(folded ? "browserPreview.show" : "browserPreview.collapse")} onClick={() => setFolded(!folded)}>
            <AliIcon name={folded ? "chevron-down" : "arrowup"} size={15} />
          </button>}
        </div>
      </div>
      {showImage && <button type="button" className={css.thumbnail} data-browser-preview-expand
        aria-label={t("browserPreview.expand")} aria-haspopup="dialog" onClick={() => setDialog(bound.previewId)}>
        {enlarged ? t("browserPreview.enlarged") : !frame ? t("browserPreview.loading") : <>
          <img data-browser-preview-frame src={frame} draggable={false} alt="" onLoad={hadFrame ? undefined : () => setHadFrame(true)} />
          <span className={css.expand}><AliIcon name="expand" size={16} /></span>
        </>}
      </button>}
      {issue ? <div className={css.notice} role="status">{issue}
        {(error === "frame" || error === "unavailable") && <button type="button" disabled={pending} onClick={retry}>{t("common.retry")}</button>}
      </div> : (ready || (enabled && phase === "starting")) && !folded && !frame && age === 2 && inView && !enlarged &&
        <div className={css.notice} role="status">{t("browserPreview.slow")}</div>}
    </section>
    {enlarged && <PreviewDialog activity={bound} frame={frame} onClose={() => setDialog(null)}
      issue={issue} onStop={stop} onTake={canTake && !pending ? take : undefined} />}
  </div>;
}

function usePreviewAge(id?: string) {
  const [age, setAge] = useState({ id: "", level: 0 });
  useEffect(() => {
    if (!id) return;
    const settle = setTimeout(() => setAge({ id, level: 1 }), 350);
    const slow = setTimeout(() => setAge({ id, level: 2 }), 2000);
    return () => { clearTimeout(settle); clearTimeout(slow); };
  }, [id]);
  return age.id === id ? age.level : 0;
}

function PreviewDialog({ activity, frame, onClose, onTake, onStop, issue }: {
  activity: BrowserPreviewState; frame: string | null; onClose: () => void; onTake?: () => void; onStop: () => void; issue: string | null;
}) {
  const { t } = useI18n();
  const modal = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useFocusTrap(modal, true, { initialFocus: close, onEscape: onClose });
  return createPortal(<div className={css.backdrop} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={modal} className={css.dialog} data-browser-preview-dialog role="dialog" aria-modal="true" aria-label={t("browserPreview.dialog")}>
      <div className={css.header}>
        <AliIcon name="eye" size={18} />
        <div className={css.text}><strong>{t("browserPreview.dialog")}</strong>
          {activity.host && <bdi className={css.meta} dir="ltr">{activity.host}</bdi>}
        </div>
        <div className={css.controls}>
          {onTake && <button type="button" className={css.action} data-browser-preview-take onClick={onTake}>{t("browserPreview.take")}</button>}
          <button type="button" className={css.stop} onClick={() => { onClose(); onStop(); }} aria-label={t("chat.stopAgent")}>
            <AliIcon name="stop" size={16} />{t("chat.stop")}
          </button>
          <button ref={close} type="button" onClick={onClose} aria-label={t("chat.close")}><AliIcon name="close" size={19} /></button>
        </div>
      </div>
      <div className={css.screen}>
        {frame ? <img data-browser-preview-frame src={frame} draggable={false} alt={t("browserPreview.dialog")} />
          : <span role="status">{issue || t("browserPreview.loading")}</span>}
      </div>
    </div>
  </div>, document.body);
}
