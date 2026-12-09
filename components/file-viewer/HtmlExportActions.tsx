"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { HTML_PREVIEW_MOBILE_WIDTH } from "@/lib/file-preview/html-preview";
import { HTML_EXPORT_DEFAULT_WIDTH } from "@/lib/file-preview/html-svg-export";
import { AliIcon } from "../AliIcon";
import { useHtmlExport } from "./useHtmlExport";
import styles from "./HtmlExportActions.module.css";

export interface HtmlExportActionsProps {
  html: string;
  title: string;
  viewport: "full" | "mobile";
  variant: "dialog" | "viewer";
  includeHtmlDownload?: boolean;
}

export function HtmlExportActions({
  html,
  title,
  viewport,
  variant,
  includeHtmlDownload = false,
}: HtmlExportActionsProps) {
  const { t } = useI18n();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const initialItem = useRef<"first" | "last">("first");
  const exportWidth = viewport === "mobile" ? HTML_PREVIEW_MOBILE_WIDTH : HTML_EXPORT_DEFAULT_WIDTH;
  const { busyAction, copyPngState, notice, dismissNotice, run, downloadHtml } = useHtmlExport({
    html,
    title,
    width: exportWidth,
    triggerRef,
  });
  const [menuHost, setMenuHost] = useState<Element | null>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 8, top: 48, maxWidth: 300, maxHeight: 180 });
  const menuOpen = menuHost !== null;

  const buttonClass = variant === "dialog" ? "mermaid-zoom-icon-button" : "file-viewer-icon-button";
  const iconSize = variant === "dialog" ? 13 : 14;
  const copyPngLabel = copyPngState === "pending"
    ? t("htmlPreview.copyingPng")
    : copyPngState === "success"
      ? t("htmlPreview.copiedPng")
      : copyPngState === "error"
        ? t("htmlPreview.copyPngFailed")
        : t("htmlPreview.copyPng");
  const copyPngIcon = copyPngState === "success" ? "check" : copyPngState === "error" ? "alert" : "picture";

  useLayoutEffect(() => {
    if (!menuOpen || !triggerRef.current) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const hostDialog = trigger.closest("dialog");
      const bounds = hostDialog
        ? hostDialog.getBoundingClientRect()
        : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      const inset = 8;
      const maxWidth = Math.min(300, Math.max(0, bounds.right - bounds.left - inset * 2));
      const menuWidth = Math.min(maxWidth, menuRef.current?.offsetWidth || 236);
      const menuHeight = menuRef.current?.scrollHeight || 112;
      const left = Math.max(bounds.left + inset, Math.min(rect.right - menuWidth, bounds.right - menuWidth - inset));
      const below = rect.bottom + 4;
      const roomBelow = bounds.bottom - inset - below;
      const roomAbove = rect.top - bounds.top - inset - 4;
      const opensBelow = roomBelow >= menuHeight || roomBelow >= roomAbove;
      const maxHeight = Math.max(0, opensBelow ? roomBelow : roomAbove);
      const top = opensBelow ? below : rect.top - 4 - Math.min(maxHeight, menuHeight);
      setMenuPosition((current) => current.left === left && current.top === top
        && current.maxWidth === maxWidth && current.maxHeight === maxHeight ? current : { left, top, maxWidth, maxHeight });
    };
    place();
    const observer = new ResizeObserver(place);
    if (menuRef.current) observer.observe(menuRef.current);
    observer.observe(triggerRef.current.closest("dialog") ?? triggerRef.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]');
    if (items?.length) items[initialItem.current === "first" ? 0 : items.length - 1].focus({ preventScroll: true });
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setMenuHost(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => window.removeEventListener("pointerdown", handlePointerDown, true);
  }, [menuOpen]);

  const closeMenu = (restoreFocus = false) => {
    setMenuHost(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      closeMenu(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        type="button"
        className={buttonClass + " " + styles.actionButton}
        data-html-export-action="copy-png"
        data-state={copyPngState}
        aria-disabled={busyAction !== null}
        title={copyPngLabel}
        aria-label={copyPngLabel}
        onClick={() => { void run("copy-png"); }}
      >
        <AliIcon name={copyPngIcon} size={iconSize} />
      </button>

      <button
        ref={triggerRef}
        type="button"
        className={buttonClass + " " + styles.actionButton}
        data-html-export-action="menu"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-disabled={busyAction !== null}
        title={t(busyAction === "export-png" ? "htmlPreview.exportingPng" : busyAction === "export-svg" ? "htmlPreview.exportingSvg" : "htmlPreview.exportMenu")}
        aria-label={t("htmlPreview.exportMenu")}
        onKeyDown={(event) => {
          if (busyAction || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
          event.preventDefault();
          initialItem.current = event.key === "ArrowDown" ? "first" : "last";
          setMenuHost(event.currentTarget.closest("dialog") ?? document.body);
        }}
        onClick={(event) => {
          if (busyAction) return;
          initialItem.current = "first";
          const host = event.currentTarget.closest("dialog") ?? document.body;
          setMenuHost((current) => (current ? null : host));
        }}
      >
        <AliIcon name="download" size={iconSize} />
      </button>

      <span className="sr-only" role="status" aria-live="polite">
        {copyPngState === "success" || copyPngState === "error" ? copyPngLabel : ""}
      </span>

      {menuHost ? createPortal(
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label={t("htmlPreview.exportMenu")}
          data-html-export-menu="true"
          style={menuPosition}
          onKeyDown={handleMenuKeyDown}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== triggerRef.current) closeMenu();
          }}
        >
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-html-export-item="png"
            tabIndex={-1}
            onClick={() => {
              closeMenu(true);
              void run("export-png");
            }}
          >
            <span className={styles.itemIcon} aria-hidden="true"><AliIcon name="picture" size={14} /></span>
            <span>{t("htmlPreview.exportPng")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-html-export-item="svg"
            tabIndex={-1}
            onClick={() => {
              closeMenu(true);
              void run("export-svg");
            }}
          >
            <span className={styles.itemIcon} aria-hidden="true"><AliIcon name="layers" size={14} /></span>
            <span>{t("htmlPreview.exportSvg")}</span>
          </button>
          {includeHtmlDownload ? (
            <>
              <div className={styles.separator} role="separator" />
              <button
                type="button"
                role="menuitem"
                className={styles.item}
                data-html-export-item="html"
                tabIndex={-1}
                onClick={() => {
                  closeMenu(true);
                  downloadHtml();
                }}
              >
                <span className={styles.itemIcon} aria-hidden="true"><AliIcon name="download" size={14} /></span>
                <span>{t("htmlPreview.downloadHtml")}</span>
              </button>
            </>
          ) : null}
        </div>,
        menuHost,
      ) : null}
      {notice ? (
        <div className={styles.notice} data-tone={notice.tone} data-in-dialog={variant === "dialog" ? "true" : undefined}>
          <div role="status">
            <strong>{notice.title}</strong>
            <p>{notice.message}</p>
          </div>
          <button
            type="button"
            className={buttonClass}
            aria-label={t("i18n.close")}
            onClick={() => {
              triggerRef.current?.focus({ preventScroll: true });
              dismissNotice();
            }}
          >
            <AliIcon name="close" size={iconSize} />
          </button>
        </div>
      ) : null}
    </>
  );
}
