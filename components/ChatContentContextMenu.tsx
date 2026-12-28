"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { copyText } from "@/lib/clipboard";
import { resolveLocalFileHref } from "@/lib/file-links";
import { failureMessage, openFileWithSystemDefaultApp, revealFile } from "@/lib/file-preview/open-linked-file";
import { FILE_REFERENCE_HREF, formatFileReference, parseFileReference, resolveFileReferenceTarget, type OpenFileReference } from "@/lib/file-references";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import { fileCapabilities, type FileAccess } from "@/lib/file-types";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import styles from "./ChatContentContextMenu.module.css";

type Target = { access?: FileAccess; text: string; path?: string; filePath?: string; openPath?: string; href?: string };
type MenuState = { point?: { x: number; y: number }; target: Target; selection: string; source: HTMLElement };

function contextTarget(element: Element, cwd?: string): Target {
  const unresolved = element.closest("[data-file-mention], [data-file-unresolved]");
  if (unresolved) return { text: unresolved.textContent?.trim() ?? "" };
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
    const access = control.dataset.chatFileAccess;
    return { text, access: access === "workspace" || access === "denied" || access === "reference" ? access : undefined,
      path: target, filePath: resolved?.filePath, openPath: resolved && reference ? target : undefined };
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
    {menu ? <ContentMenu key={`${menu.point?.x}:${menu.point?.y}:${menu.target.path ?? menu.target.href ?? menu.target.text}`} menu={menu} access={menu.target.access} onClose={close} onOpenFile={onOpenFile} sessionId={sessionId} /> : null}
  </div>;
}

/** Card paths have already been resolved relative to the originating conversation. */
export function FileCardMenu({ filePath, anchor, ...props }: {
  filePath: string;
  access?: FileAccess;
  sessionId?: string;
  onOpenFile: OpenFileReference;
  anchor: HTMLButtonElement;
  onClose: () => void;
}) {
  const target = { text: "", path: filePath, filePath, openPath: filePath };
  return <ContentMenu key={filePath} menu={{ target, selection: "", source: anchor }} {...props} />;
}

function ContentMenu({ menu, onClose, onOpenFile, sessionId, access }: { menu: MenuState; access?: FileAccess; onClose: () => void; onOpenFile?: OpenFileReference; sessionId?: string }) {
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
  const capabilities = filePath && fileCapabilities(filePath, access);
  const copyPaths = path && <>
    <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(path)}><AliIcon name="copy" size={15} />{t("files.copyPath")}</button>
    {filePath && filePath !== path && <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(filePath)}><AliIcon name="copy" size={15} />{t("chatContext.copyFilePath")}</button>}
  </>;
  const reveal = (!capabilities || capabilities.canReveal) && (access !== "reference" || sessionId) &&
    <button type="button" role="menuitem" aria-disabled={busy || !filePath || !desktop?.revealPath} disabled={!filePath || !desktop?.revealPath}
      title={!desktop?.revealPath ? t("chatContext.desktopOnly") : undefined}
      onClick={() => {
        void run(async signal => {
          if (!filePath) return "fileReference.unavailable";
          const result = await revealFile({ filePath, sessionId: access === "workspace" ? undefined : sessionId, desktop, signal });
          if (result.kind === "external-failed") return failureMessage[result.reason];
        }, "chatContext.revealFailed");
      }}><AliIcon name="folder-open" size={15} />{t("chatContext.reveal")}</button>;
  const download = filePath && openPath && capabilities && capabilities.canDownload &&
    <button type="button" role="menuitem" aria-disabled={busy} onClick={() => {
      if (busy) return;
      const link = document.createElement("a");
      link.href = getFileApiUrl(filePath, "download", sessionId);
      link.download = getFileName(filePath);
      link.click();
      closeAndRestoreFocus();
    }}><AliIcon name="download" size={15} />{t("i18n.downloadFile")}</button>;
  const external = filePath && openPath && capabilities && capabilities.canSystemOpen && (anchor || desktop?.openPath) &&
    <button type="button" role="menuitem" aria-disabled={busy || !desktop?.openPath} disabled={!desktop?.openPath}
      title={!desktop?.openPath ? t("files.desktopOpenOnly") : undefined}
      onClick={() => {
        void run(async signal => {
          const result = await openFileWithSystemDefaultApp({ filePath, desktop, signal });
          if (result.kind === "opened-external") return;
          return failureMessage[result.reason];
        }, "files.openWithDefaultAppFailed");
      }}><AliIcon name="export" size={15} />{t("files.openWithDefaultApp")}</button>;
  const preview = openPath && onOpenFile && capabilities && capabilities.canPreview &&
    <button type="button" role="menuitem" aria-disabled={busy} onClick={() => {
      if (busy) return;
      closeAndRestoreFocus();
      onOpenFile(openPath, { sourceSessionId: sessionId ?? null, preferBuiltIn: true, ...(anchor ? { modeHint: "preview" } : {}) });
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
    {anchor ? <>{preview}{external}{download}{reveal}{copyPaths}</>
      : path ? <>{copyPaths}{reveal}{external}{preview}{download}</>
      : target.href ? <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(target.href!)}><AliIcon name="link" size={15} />{t("chatContext.copyLink")}</button> : null}
    {target.text && target.text !== selection && target.text !== (target.path ?? target.href) ? <button type="button" role="menuitem" aria-disabled={busy} onClick={() => copy(target.text)}><AliIcon name="copy" size={15} />{t("chatContext.copyText")}</button> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>, document.body);
}
