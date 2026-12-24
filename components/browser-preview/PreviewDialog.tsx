"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import css from "./BrowserActivityCard.module.css";

export type PreviewOrigin = { id: string; button: HTMLButtonElement; aspect: number };

// Move the already decoded image between the two surfaces before paint. A new
// <img> with the same blob URL can still flash blank during the first frames.
export function PreviewFrame({ image, onShown }: {
  image: HTMLImageElement; onShown?: (shown: boolean) => void;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    slot.current!.appendChild(image);
    return () => image.remove();
  }, [image]);
  useLayoutEffect(() => { onShown?.(true); }, [onShown]);
  return <span ref={slot} />;
}

// Match the painted image inside the object-fit: contain thumbnail, including
// letterboxing. The conversation may have advanced since the preview opened.
function thumbnailTransform(button: HTMLElement, screen: HTMLElement) {
  const from = button.getBoundingClientRect();
  const to = screen.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height || from.bottom <= 0 || from.top >= innerHeight) return null;
  const x = from.left - to.left + (from.width - to.width) / 2;
  const y = from.top - to.top + (from.height - to.height) / 2;
  const scale = Math.min(from.width / to.width, from.height / to.height);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function PreviewDialog({ origin, host, frame, onClose, onTake, onStop, issue }: {
  origin: PreviewOrigin; host?: string; frame: HTMLImageElement | null; onClose: () => void;
  onTake?: () => void; onStop: () => void; issue: string | null;
}) {
  const { t } = useI18n();
  const modal = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const screen = useRef<HTMLButtonElement>(null);
  const zoom = useRef<Animation | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    const target = screen.current!;
    const start = thumbnailTransform(origin.button, target);
    if (start && !reduceMotion()) {
      zoom.current = target.animate([{ transform: start }, { transform: "none" }],
        { duration: 320, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
    return () => zoom.current?.cancel();
  }, [origin]);

  function dismiss() {
    if (closing) return;
    const target = screen.current;
    if (!target || reduceMotion()) return onClose();
    // A quick Escape reverses from the current position, even mid-zoom.
    const current = getComputedStyle(target).transform;
    zoom.current?.cancel();
    const end = thumbnailTransform(origin.button, target);
    setClosing(true);
    const frames = end
      ? [{ transform: current }, { transform: end }]
      : [{ transform: current, opacity: 1 }, { transform: current, opacity: 0 }];
    zoom.current = target.animate(frames, { duration: 220, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" });
    zoom.current.onfinish = onClose;
  }

  useFocusTrap(modal, true, { initialFocus: close, onEscape: dismiss });
  return createPortal(<div className={css.backdrop} data-closing={closing || undefined}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div ref={modal} className={css.dialog} data-browser-preview-dialog role="dialog" aria-modal="true" aria-label={t("browserPreview.dialog")}
      style={{ width: `min(100%, 1440px, (100dvh - 112px) * ${origin.aspect})` }}>
      <div className={css.header}>
        <AliIcon name="eye" size={18} />
        <div className={css.text}><strong>{t("browserPreview.dialog")}</strong>
          {host && <bdi className={css.meta} dir="ltr">{host}</bdi>}
        </div>
        <div className={css.controls} inert={closing}>
          {onTake && <button type="button" className={css.action} data-browser-preview-take onClick={onTake}>{t("browserPreview.take")}</button>}
          <button type="button" className={css.stop} onClick={() => { onClose(); onStop(); }} aria-label={t("chat.stopAgent")}>
            <AliIcon name="stop" size={16} />{t("chat.stop")}
          </button>
          <button ref={close} type="button" onClick={dismiss} aria-label={t("chat.close")}><AliIcon name="close" size={19} /></button>
        </div>
      </div>
      <button type="button" ref={screen} className={css.screen} style={{ aspectRatio: origin.aspect }}
        aria-label={t("browserPreview.zoomOut")} onClick={dismiss}>
        {frame ? <PreviewFrame image={frame} />
          : <span role="status">{issue || t("browserPreview.loading")}</span>}
      </button>
    </div>
  </div>, document.body);
}
