"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { resolveReplyFileTarget, type ReplyFileTarget } from "@/lib/file-preview/reply-file-target";
import { useI18n } from "@/hooks/useI18n";
import { createLocalFileLinkClickHandler } from "@/lib/file-link-click";
import { getFileName } from "@/lib/file-paths";
import { canOpenWithSystemDefaultApp, getFileViewerKind } from "@/lib/file-types";
import { isDeliverableFilePath } from "@/lib/file-references";
import { AliIcon } from "../AliIcon";
import { getFileIcon } from "../FileIcons";

export interface ReplyReference {
  path: string;
  link: HTMLAnchorElement;
  description?: string;
}

export const ReplyFileContext = createContext<{
  register: (item: ReplyReference) => () => void;
  showCard: (path: string, link: HTMLAnchorElement | null) => void;
  openFile: (path: string) => void;
} | null>(null);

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

type Props = ComponentPropsWithoutRef<"a"> & {
  path: string;
  hasLocation: boolean;
  sessionId?: string;
  recoverMissing?: boolean;
  onOpen: () => void;
};

export function ReplyFileLink({ path, hasLocation, sessionId, recoverMissing, onOpen, children, ...props }: Props) {
  const { t } = useI18n();
  const context = useContext(ReplyFileContext);
  const absolute = /^(?:[a-z]:\/|\/)/i.test(path);
  const card = !hasLocation && isDeliverableFilePath(path) && absolute ? context : null;
  const source = useRef<HTMLAnchorElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [failure, setFailure] = useState<ReplyFileTarget>();
  const error = failure?.path === path ? failure.error : undefined;
  useEffect(() => () => pending.current?.abort(), [path, sessionId]);
  const open = async () => {
    if (card) return card.openFile(path);
    // Leave unresolved paths to the workspace guard and external files to
    // openLinkedFile's systemOpen metadata check and recovery notice.
    if (!absolute || (getFileViewerKind(path) === "unsupported" && canOpenWithSystemDefaultApp(path))) return onOpen();
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const target = await resolveReplyFileTarget(path, undefined, sessionId, controller.signal);
    if (controller.signal.aborted) return;
    pending.current = null;
    // Only project-relative references may need FileViewer's filename search.
    // It preserves line/column and asks the user to choose ambiguous matches.
    if (target.error && !(recoverMissing && target.error === "fileReference.missing")) {
      setFailure(target);
      return;
    }
    setFailure(undefined);
    onOpen();
  };
  const name = getFileName(path);
  const register = useCallback((link: HTMLAnchorElement | null) => {
    if (!link || !card) return;
    source.current = link;
    const label = (typeof children === "string" ? children : link.textContent)?.trim().replace(/\s+/g, " ");
    const description = label && !label.toLowerCase().replaceAll("\\", "/").endsWith(name.toLowerCase()) ? label : undefined;
    return card.register({ path, link, description });
  }, [card, name, path, children]);
  const jump = t("fileCard.toCard", { name });
  return (
    <span className="reply-file-chip" data-error={error}>
      <a {...props} ref={register} title={error ? t(error) : props.title} onClick={createLocalFileLinkClickHandler(path, open)}>
        <ReplyFileIcon path={path} size={15} />
        <span>{children}</span>
      </a>
      {error && <span role="status">{t(error)}</span>}
      {card && (
        <button type="button" title={jump} aria-label={jump} onClick={() => card.showCard(path, source.current)}>
          <AliIcon name="arrowdown" size={13} />
        </button>
      )}
    </span>
  );
}
