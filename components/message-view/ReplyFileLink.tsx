"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { resolveReplyFileTarget, type ReplyFileTarget, type ReplyFileSource } from "@/lib/file-preview/reply-file-target";
import { TurnFileContext } from "./TurnFileContext";
import { useI18n } from "@/hooks/useI18n";
import { createLocalFileLinkClickHandler } from "@/lib/file-link-click";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import { matchTurnFiles } from "@/lib/file-preview/turn-files";
import { fileReferenceKey, resolveLocalFileHref } from "@/lib/file-links";
import { canOpenWithSystemDefaultApp, getFileViewerKind } from "@/lib/file-types";
import { formatFileReference, isDeliverableFilePath, type FileReference } from "@/lib/file-references";
import { AliIcon } from "../AliIcon";
import { getFileIcon } from "../FileIcons";

export interface ReplyReference extends ReplyFileSource {
  path: string;
  link: HTMLAnchorElement;
  description?: string;
  recoverMissing?: boolean;
}

export const ReplyFileContext = createContext<{
  register: (item: ReplyReference) => () => void;
  showCard: (key: string, link: HTMLAnchorElement | null) => void;
  openFile: (key: string) => void;
} | null>(null);

// An unresolved group must not be folded into an explicit ./name link.
export function replyCardKey(path: string, paths?: readonly string[]) {
  return paths && paths.length > 1 ? JSON.stringify(paths.map(value => fileReferenceKey(value))) : fileReferenceKey(path);
}

export function focusReference(element?: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// Distinguish presentations and tables, which otherwise share generic document glyphs.
export function ReplyFileIcon({ path, size }: { path: string; size: number }) {
  const slides = /\.(?:pptx?|odp|key)$/i.test(path);
  const table = /\.(?:[ct]sv|xlsx?|ods|numbers)$/i.test(path);
  if (!slides && !table) return getFileIcon(path, size);
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" fill="none">
      <path d="M7 1h12l8 8v19a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z" fill={slides ? "#db582f" : "#198458"} />
      <path d="M19 1v6a2 2 0 0 0 2 2h6Z" fill="white" opacity=".48" />
      {slides ? (
        <path fill="white" d="M15 12a6 6 0 1 0 6 6h-6Zm1.5-1.5v6h6a6 6 0 0 0-6-6" />
      ) : (
        <path d="M9 13h13v11H9zM9 17h13M9 20.5h13M14 13v11" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/** Consume provenance at each link, without replacing Markdown's component
 * factories (which would unmount streaming HTML and other stateful blocks). */
export function MarkdownReplyFile({ reference, mention, image, cwd, sessionId, onOpen, children, ...props }:
  ComponentPropsWithoutRef<"a"> & {
    reference: FileReference; mention?: boolean; image?: ComponentPropsWithoutRef<"img">;
    cwd?: string; sessionId?: string; onOpen: (path: string) => void;
  }) {
  const { files } = useContext(TurnFileContext);
  const paths = matchTurnFiles(files, reference.path, cwd);
  const bare = !/[\\/]/.test(reference.path);
  if (bare && !paths && !reference.line && mention) return <span data-file-mention="true">{children}</span>;
  const resolved = paths?.length === 1 ? paths[0] : resolveLocalFileHref(reference.path, cwd);
  const path = resolved ?? reference.path;
  const withLocation = (target: string) => formatFileReference({ ...reference, path: target });
  return <>
    {image && resolved && !resolved.startsWith("//") && (!bare || paths?.length === 1) && (
      // eslint-disable-next-line @next/next/no-img-element
      <img {...image} src={getFileApiUrl(resolved, "read", sessionId)} alt={image.alt ?? ""} loading="lazy" />
    )}
    <ReplyFileLink {...props} path={path} hasLocation={!!reference.line} title={withLocation(path)}
      cwd={cwd} paths={paths} bare={bare} sessionId={sessionId} onOpen={target => onOpen(withLocation(target))}
      recoverMissing={!paths && !!resolved && !/^(?:[a-z]:|[\\/]|file:)/i.test(reference.path)}>
      {children || getFileName(path)}
    </ReplyFileLink>
  </>;
}

type Props = ComponentPropsWithoutRef<"a"> & ReplyFileSource & {
  path: string;
  hasLocation: boolean;
  sessionId?: string;
  recoverMissing?: boolean;
  cwd?: string;
  onOpen: (path: string) => void;
};

export function ReplyFileLink({ path, hasLocation, sessionId, recoverMissing, cwd, bare, paths, onOpen, children, ...props }: Props) {
  const { t } = useI18n();
  const context = useContext(ReplyFileContext);
  const { entryId } = useContext(TurnFileContext);
  const absolute = /^(?:[a-z]:\/|\/)/i.test(path);
  const card = !hasLocation && isDeliverableFilePath(path) && absolute ? context : null;
  const source = useRef<HTMLAnchorElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [failure, setFailure] = useState<ReplyFileTarget>();
  const error = failure?.path === path ? failure.error : undefined;
  useEffect(() => () => pending.current?.abort(), [path, sessionId]);
  const open = async (selected?: string) => {
    if (card) return card.openFile(replyCardKey(path, paths));
    // Leave unresolved paths to the workspace guard and external files to
    // openLinkedFile's systemOpen metadata check and recovery notice.
    const lookup = bare && Boolean(paths || entryId) && !selected;
    if (!absolute || (!lookup && !selected && getFileViewerKind(path) === "unsupported" && canOpenWithSystemDefaultApp(path))) return onOpen(path);
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const target = await resolveReplyFileTarget(selected ?? path, lookup ? cwd : undefined, sessionId, controller.signal,
      selected ? undefined : { bare, paths, entryId });
    if (controller.signal.aborted) return;
    pending.current = null;
    // Only project-relative references may need FileViewer's filename search.
    // It preserves line/column and asks the user to choose ambiguous matches.
    const viewerCanRecover = !lookup && !selected && recoverMissing && target.error === "fileReference.missing";
    if (target.choices || (target.error && !viewerCanRecover)) {
      setFailure({ ...target, path });
      return;
    }
    setFailure(undefined);
    onOpen(target.path);
  };
  const name = getFileName(path);
  const register = useCallback((link: HTMLAnchorElement | null) => {
    if (!link || !card) return;
    source.current = link;
    const label = (typeof children === "string" ? children : link.textContent)?.trim().replace(/\s+/g, " ");
    const description = label && !label.toLowerCase().replaceAll("\\", "/").endsWith(name.toLowerCase()) ? label : undefined;
    return card.register({ path, link, description, paths, bare, recoverMissing });
  }, [card, name, path, children, paths, bare, recoverMissing]);
  const jump = t("fileCard.toCard", { name });
  return (
    <span className="reply-file-chip" data-error={error}>
      <a {...props} ref={register} title={error ? t(error) : props.title}
        data-chat-file-path={paths?.length === 1 ? props.title : undefined}
        data-file-unresolved={bare && paths?.length !== 1 ? "true" : undefined}
        onClick={createLocalFileLinkClickHandler(path, () => void open())}>
        <ReplyFileIcon path={path} size={15} />
        <span>{children}</span>
      </a>
      {error && <span role="status">{t(error)}</span>}
      {failure?.path === path && failure.choices && (
        <span className="reply-file-choices" role="group" aria-label={t("fileReference.choose")}>
          {failure.choices.truncated && <span>{t("fileReference.truncated")}</span>}
          {failure.choices.matches.map(match => <button key={match} type="button" onClick={() => void open(match)}>{match}</button>)}
          <button type="button" onClick={() => setFailure(undefined)}>{t("i18n.close")}</button>
        </span>
      )}
      {card && (
        <button type="button" title={jump} aria-label={jump} onClick={() => card.showCard(replyCardKey(path, paths), source.current)}>
          <AliIcon name="arrowdown" size={13} />
        </button>
      )}
    </span>
  );
}
