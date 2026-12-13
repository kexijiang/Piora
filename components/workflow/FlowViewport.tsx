"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "./FlowViewport.module.css";

interface Point { x: number; y: number }
interface Camera extends Point { scale: number }
type View = "start" | "follow" | "fit" | Camera;

interface Props {
  width: number;
  height: number;
  active: boolean;
  children: ReactNode;
  focus?: Point;
}

const MAX_ZOOM = 2.5;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function FlowViewport({ width, height, active, children, focus }: Props) {
  const { t } = useI18n();
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [view, setView] = useState<View>(active ? "follow" : "start");
  const drag = useRef<{ id: number; origin: Point; camera: Camera } | null>(null);

  const measure = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (w && h) setSize(previous => previous.width === w && previous.height === h ? previous : { width:w, height:h });
  }, []);
  // A font change resizes both the graph and its toolbar. Measure the new
  // viewport before painting the graph or follow can briefly use the old size.
  useLayoutEffect(measure, [measure, width, height]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  // X is measured from the center line. A new, wider parallel batch can
  // change the graph width without displacing a user's current reading point.
  const fitWidth = Math.min(1, size.width / Math.max(1, width));
  const fit = Math.min(fitWidth, size.height / Math.max(1, height));
  const minZoom = Math.min(fit, .2);
  const centerX = size.width / 2, centerY = size.height / 2;
  const resolve = useCallback((mode: View): Camera => {
    if (typeof mode !== "string") return mode;
    const scale = mode === "fit" ? fit : Math.max(.4, fitWidth);
    const half = Math.min(height / 2, centerY / scale);
    return { x: 0, y: mode === "follow" ? height - half : half, scale };
  }, [centerY, fit, fitWidth, height]);
  const camera = resolve(view);
  const { scale } = camera;
  const left = centerX - (width / 2 + camera.x) * scale, top = centerY - camera.y * scale;

  const focusX = focus && focus.x - width / 2, focusY = focus?.y;
  const previousFocus = useRef<Point | undefined>(undefined);
  useLayoutEffect(() => {
    if (focusX === undefined || focusY === undefined) {
      previousFocus.current = undefined;
      return;
    }
    if (previousFocus.current?.x === focusX && previousFocus.current.y === focusY) return;
    previousFocus.current = { x: focusX, y: focusY };
    // Keep adjacent branches visible when the whole chart fits on an axis.
    const centered = (pos: number, extent: number, half: number) =>
      extent * scale <= half * 2 ? extent / 2 : clamp(pos, half / scale, extent - half / scale);
    const viewportWidth = viewport.current?.clientWidth || size.width;
    setView({
      x: centered(focusX + width / 2, width, viewportWidth / 2) - width / 2,
      y: centered(focusY, height, centerY), scale,
    });
  }, [focusX, focusY, scale, width, height, size.width, centerY]);

  const move = useCallback((dx: number, dy: number, start?: Camera) => {
    setView(current => {
      const { x, y, scale } = start ?? resolve(current);
      return { x: clamp(x + dx / scale, -width / 2, width / 2), y: clamp(y + dy / scale, 0, height), scale };
    });
  }, [height, resolve, width]);

  const zoom = useCallback((factor: number, dx = 0, dy = 0) => {
    setView(current => {
      const { x, y, scale } = resolve(current);
      const next = clamp(scale * factor, minZoom, MAX_ZOOM);
      const shift = 1 / scale - 1 / next;
      return { x: clamp(x + dx * shift, -width / 2, width / 2), y: clamp(y + dy * shift, 0, height), scale: next };
    });
  }, [height, minZoom, resolve, width]);

  useLayoutEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      const dy = event.deltaY * unit;
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect();
        zoom(Math.exp(-clamp(dy, -120, 120) * .003), event.clientX - rect.left - centerX, event.clientY - rect.top - centerY);
      } else if (event.shiftKey && !event.deltaX) move(dy, 0);
      else move(event.deltaX * unit, dy);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [centerX, centerY, move, zoom]);

  return <div className={styles.flowSurface}>
    <div ref={viewport} className={styles.flowViewport} data-flow-viewport="" tabIndex={0}
      role="group" aria-label={t("chat.flow.title")}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button, a, input")) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, origin: { x: event.clientX, y: event.clientY }, camera };
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.id === event.pointerId) move(start.origin.x - event.clientX, start.origin.y - event.clientY, start.camera);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        switch (event.key) {
          case "ArrowLeft": move(-60, 0); break;
          case "ArrowRight": move(60, 0); break;
          case "ArrowUp": move(0, -60); break;
          case "ArrowDown": move(0, 60); break;
          case "Home": setView("start"); break;
          case "End": setView("follow"); break;
          case "+": case "=": zoom(1.2); break;
          case "-": zoom(1 / 1.2); break;
          default: return;
        }
        event.preventDefault();
      }}
      onFocus={event => {
        if (event.target === event.currentTarget || !event.target.matches(":focus-visible")) return;
        const rect = event.target.getBoundingClientRect(), bounds = event.currentTarget.getBoundingClientRect();
        if (rect.top < bounds.top || rect.bottom > bounds.bottom || rect.left < bounds.left || rect.right > bounds.right) {
          move(rect.left + rect.width / 2 - bounds.left - centerX, rect.top + rect.height / 2 - bounds.top - centerY);
        }
      }}>
      <div data-flow-world="" className={styles.flowWorld}
        style={{ width, height, transform: `translate(${left}px, ${top}px) scale(${scale})` }}>
        {children}
      </div>
    </div>
    <div className={styles.flowControls}>
      <div className={styles.zoomGroup}>
        <button type="button" data-flow-action="out" title={t("i18n.zoomOut")} aria-label={t("i18n.zoomOut")}
          disabled={scale <= minZoom} onClick={() => zoom(1 / 1.2)}><AliIcon name="minus" size={15} /></button>
        <button type="button" data-flow-action="reset" title={t("chat.flow.zoomReset")} onClick={() => setView({ ...camera, scale: 1 })}>
          {Math.max(1, Math.round(scale * 100))}%
        </button>
        <button type="button" data-flow-action="in" title={t("i18n.zoomIn")} aria-label={t("i18n.zoomIn")}
          disabled={scale >= MAX_ZOOM} onClick={() => zoom(1.2)}><AliIcon name="plus" size={15} /></button>
        <span aria-hidden="true" />
        <button type="button" data-flow-action="fit" title={t("i18n.fitToView")} aria-label={t("i18n.fitToView")}
          onClick={() => setView("fit")}><AliIcon name="fullscreen" size={15} /></button>
      </div>
      {active && view !== "follow" && <button type="button" data-flow-action="follow" className={styles.followButton}
        title={t("chat.resumeAutoScroll")} aria-label={t("chat.flow.follow")} onClick={() => setView("follow")}>
        <AliIcon name="arrowdown" size={14} /><span>{t("chat.flow.follow")}</span>
      </button>}
    </div>
  </div>;
}
