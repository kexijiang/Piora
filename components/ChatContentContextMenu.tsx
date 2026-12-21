"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { copyText } from "@/lib/clipboard";
import { resolveLocalFileHref } from "@/lib/file-links";
import { buildFileMetaUrl, openFileWithSystemDefaultApp } from "@/lib/file-preview/open-linked-file";
import { FILE_REFERENCE_HREF, formatFileReference, parseFileReference, resolveFileReferenceTarget, type OpenFileReference } from "@/lib/file-references";
import { canOpenWithSystemDefaultApp, getFileViewerKind } from "@/lib/file-types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import styles from "./ChatContentContextMenu.module.css";

type Target = { text: string; path?: string; filePath?: string; openPath?: string; href?: string };
type MenuState = { point?: { x: number; y: number }; target: Target; selection: string; source: HTMLElement };

function contextTarget(element: Element, cwd?: string): Target {
  const control = element.closest<HTMLElement>("[data-chat-file-path], a[href]")
    ?? element.closest<HTMLElement>("button, [role=button], code");
  if (!control) return { text: "" };
  const text = control.textContent?.trim() ?? "";
  const href = control.getAttribute("href") ?? "";
  let path = control.getAttribute("data-chat-file-path");
  if (!path && href.startsWith(FILE_REFERENCE_HREF)) {
    try { path = decodeURIComponent(href.slice(FILE_REFERENCE_HREF.length)); } catch { /* Leave malformed links inert. */ }
  } else if (!path && resolveLocalFileHref(href, cwd)) {
    try { path = decodeURIComponent(href); } catch { path = href; }
  } else if (!path && control.tagName === "CODE" && !control.closest("pre")
    && (parseFileReference(text) || /^(?:[a-z]:[\\/]|\\\\|\/|\.\.?[\\/]|file:\/\/)/i.test(text))) {
    path = text;
  }
  if (path) {
    const resolved = /[\x00-\x1f\x7f]/.test(path) ? null : resolveFileReferenceTarget(path, cwd);
    const reference = parseFileReference(path);
    const target = resolved ? formatFileReference({ path: resolved.filePath, line: resolved.line, column: resolved.column }) : path;
    return { text, path: target, filePath: resolved?.filePath, openPath: resolved && reference ? target : undefined };
  }
  return { text, ...(href && !href.startsWith(FILE_REFERENCE_HREF) ? { href: control instanceof HTMLAnchorElement ? control.href : href } : {}) };
}

/** One delegated menu per message, including links nested in tool result cards. */
export function ChatContentContextMenu({ children, cwd, sessionId, onOpenFile }: { children: ReactNode; cwd?: string; sessionId?: string; onOpenFile?: OpenFileReference }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const show = (element: Element, container: HTMLElement, x: number, y: number) => {
    // Editors retain their native cut/copy/paste menu.
    if (element.closest("input, textarea, [contenteditable=true], [role=textbox]")) return false;
    const selection = window.getSelection();
    const selectedText = selection?.anchorNode && selection.focusNode
      && container.contains(selection.anchorNode) && container.contains(selection.focusNode) ? selection.toString() : "";
    const target = contextTarget(element, cwd);
    if (!target.text && !target.path && !target.href && !selectedText) return false;
    const source = element.closest<HTMLElement>("a, button, [tabindex]") ?? container;
    const bounds = element.getBoundingClientRect();
    setMenu({ target, selection: selectedText, source, point: { x: x || bounds.left, y: y || bounds.bottom } });
    return true;
  };

  return <div className={styles.container}
    onContextMenu={event => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (show(event.target, event.currentTarget, event.clientX, event.clientY)) { event.preventDefault(); event.stopPropagation(); }
    }}
    onKeyDown={event => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if ((event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) && show(event.target, event.currentTarget, 0, 0)) {
        event.preventDefault(); event.stopPropagation();
      }
    }}>
    {children}
    {menu ? <ContentMenu key={`${menu.point?.x}:${menu.point?.y}:${menu.target.path ?? menu.target.href ?? menu.target.text}`} menu={menu} onClose={close} onOpenFile={onOpenFile} sessionId={sessionId} /> : null}
  </div>;
}

/** Card paths have already been resolved relative to the originating conversation. */
export function FileCardMenu({ filePath, anchor, ...props }: {
  filePath: string;
  sessionId?: string;
  onOpenFile: OpenFileReference;
  anchor: HTMLButtonElement;
  onClose: () => void;
}) {
  const target = { text: "", path: filePath, filePath, openPath: filePath };
  return <ContentMenu key={filePath} menu={{ target, selection: "", source: anchor }} {...props} />;
}

function ContentMenu({ menu, onClose, onOpenFile, sessionId }: { menu: MenuState; onClose: () => void; onOpenFile?: OpenFileReference; sessionId?: string }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const anchor = menu.point ? null : menu.source;
  const desktop = window.piDesktop;
  const closeAndRestoreFocus = () => {
    if (menu.source.isConnected) menu.source.focus({ preventScroll: true });
    onClose();
  };

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    const { width, height } = bounds;
    const trigger = menu.source.getBoundingClientRect();
    const x = menu.point?.x ?? trigger.right - width;
    const below = trigger.bottom + 4;
    const y = menu.point?.y ?? (below + height <= window.innerHeight - 6 ? below : trigger.top - height - 4);
    element.style.left = `${Math.max(6, Math.min(x, window.innerWidth - width - 6))}px`;
    element.style.top = `${Math.max(6, Math.min(y, window.innerHeight - height - 6))}px`;
  }, [menu, error]);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    return () => pending.current?.abort();
  }, []);

  useEffect(() => {
    const outside = (event: Event) => {
      // Let the trigger handle a second click without reopening the menu.
      if (event instanceof PointerEvent && event.button === 0 && anchor?.contains(event.target as Node)) return;
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [anchor, onClose]);

  const run = async (action: (signal: AbortSignal) => Promise<string | void>, fallback: string) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError("");
    try {
      const errorKey = await action(controller.signal);
      if (controller.signal.aborted) return;
      if (errorKey) { setError(t(errorKey)); return; }
      closeAndRestoreFocus();
    } catch { if (!controller.signal.aborted) setError(t(fallback)); }
    finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const copy = (value: string) => { void run(() => copyText(value), "chatContext.copyFailed"); };
  const { target, selection } = menu;
  const { filePath, path, openPath } = target;
  const allowSystemOpen = Boolean(filePath && canOpenWithSystemDefaultApp(filePath));
  const unsupported = filePath && getFileViewerKind(filePath) === "unsupported";
  const revealOnly = !allowSystemOpen && unsupported;
  const revealPath = desktop?.revealPath;
  const copyPaths = path && <>
    <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(path)}><AliIcon name="copy" size={15} />{t("files.copyPath")}</button>
    {filePath && filePath !== path && <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(filePath)}><AliIcon name="copy" size={15} />{t("chatContext.copyFilePath")}</button>}
  </>;
  const reveal = <button type="button" role="menuitem" aria-disabled={busy || !filePath || !revealPath} disabled={!filePath || !revealPath}
    title={!revealPath ? t("chatContext.desktopOnly") : undefined}
    onClick={() => {
      if (!filePath || !revealPath) return;
      void run(async signal => {
        if (anchor || revealOnly) {
          const response = await fetch(buildFileMetaUrl(filePath, { sessionId }), { cache: "no-store", redirect: "error", signal });
          if (response.status === 404) return "fileReference.missing";
          if (response.status === 403) return "fileReference.denied";
          if (!response.ok || signal.aborted) return "chatContext.revealFailed";
        }
        if (!await revealPath(filePath)) return "chatContext.revealFailed";
      }, "chatContext.revealFailed");
    }}><AliIcon name="folder-open" size={15} />{t("chatContext.reveal")}</button>;
  const external = filePath && openPath && allowSystemOpen && (anchor || desktop?.openPath) &&
    <button type="button" role="menuitem" aria-disabled={busy || !desktop?.openPath} disabled={!desktop?.openPath}
      title={!desktop?.openPath ? t("files.desktopOpenOnly") : undefined}
      onClick={() => {
        void run(async signal => {
          const result = await openFileWithSystemDefaultApp({ filePath, desktop, signal });
          if (result.kind === "opened-external") return;
          if (result.reason === "missing") return "fileReference.missing";
          if (result.reason === "denied") return "fileReference.denied";
          if (result.reason === "executable") return "files.executableRevealOnly";
          return "files.openWithDefaultAppFailed";
        }, "files.openWithDefaultAppFailed");
      }}><AliIcon name="export" size={15} />{t("files.openWithDefaultApp")}</button>;
  const preview = openPath && onOpenFile && !(anchor ? unsupported : revealOnly) &&
    <button type="button" role="menuitem" aria-disabled={busy} onClick={() => {
      if (busy) return;
      closeAndRestoreFocus();
      onOpenFile(openPath, anchor ? { preferBuiltIn: true, modeHint: "preview" } : { preferBuiltIn: true });
    }}><AliIcon name="file" size={15} />{t(anchor ? "files.previewInPiora" : "files.openInPiora")}</button>;

  return createPortal(<div ref={ref} className={styles.menu} role="menu" aria-label={t(anchor ? "files.contextMenu" : "chatContext.menu")} aria-busy={busy}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); closeAndRestoreFocus(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[index]?.focus();
    }}>
    {selection ? <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(selection)}><AliIcon name="copy" size={15} />{t("chatContext.copySelection")}</button> : null}
    {anchor ? <>{preview}{external}{reveal}{copyPaths}</>
      : path ? <>{copyPaths}{reveal}{external}{preview}</>
      : target.href ? <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(target.href!)}><AliIcon name="link" size={15} />{t("chatContext.copyLink")}</button> : null}
    {target.text && target.text !== selection && target.text !== (target.path ?? target.href) ? <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(target.text)}><AliIcon name="copy" size={15} />{t("chatContext.copyText")}</button> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>, document.body);
}
