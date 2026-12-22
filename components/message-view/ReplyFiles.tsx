"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useImageHover } from "@/hooks/useImageHover";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import { buildFileMetaUrl } from "@/lib/file-preview/open-linked-file";
import type { OpenFileReference } from "@/lib/file-references";
import { getFileExt, getFileViewerKind, IMAGE_PREVIEW_MAX_BYTES } from "@/lib/file-types";
import { AliIcon } from "../AliIcon";
import { FileCardMenu } from "../ChatContentContextMenu";
import { formatFileSize } from "../chat-input/shared";
import { focusReference, ReplyFileContext, ReplyFileIcon, type ReplyReference } from "./ReplyFileLink";
import styles from "./ReplyFiles.module.css";

function pathKey(path: string) {
  return /^(?:[a-z]:\/|\/\/)/i.test(path) ? path.toLowerCase() : path;
}

type Actions = { sessionId?: string; onOpenFile: OpenFileReference };

// Collect the actual rendered references, including worker-rendered long replies.
// One provider spans all text blocks and stays mounted through streaming settlement.
export function ReplyFiles({ children, sessionId, onOpenFile }: Partial<Actions> & { children: ReactNode }) {
  const [references, setReferences] = useState<ReplyReference[]>([]);
  const cards = useRef(new Map<string, HTMLElement>());
  const origin = useRef<ReplyReference | null>(null);
  const context = useMemo(() => ({
    register(item: ReplyReference) {
      setReferences(current => [...current, item]);
      return () => setReferences(current => current.filter(other => other !== item));
    },
    showCard(path: string, link: HTMLAnchorElement | null) {
      origin.current = link ? { path, link } : null;
      focusReference(cards.current.get(pathKey(path)));
    },
  }), []);
  const files = useMemo(() => {
    const unique = new Map<string, ReplyReference>();
    for (const item of references) {
      const key = pathKey(item.path);
      const previous = unique.get(key);
      if (!previous) unique.set(key, item);
      else if (!previous.description && item.description) unique.set(key, { ...previous, description: item.description });
    }
    return [...unique];
  }, [references]);
  return (
    <div className="message-assistant-blocks">
      <ReplyFileContext.Provider value={onOpenFile ? context : null}>
        {children}
      </ReplyFileContext.Provider>
      {onOpenFile && files.length > 0 && (
        <div className={styles.replyFiles}>
          {files.map(([key, file]) => (
            <div key={`${sessionId}:${file.path}`} tabIndex={-1} className={styles.replyCard} title={file.path} data-chat-file-path={file.path}
              ref={node => { if (node) cards.current.set(key, node); else cards.current.delete(key); }}>
              <FileCard file={file} sessionId={sessionId} onOpenFile={onOpenFile} onBack={() => {
                const source = origin.current;
                focusReference(source?.link.isConnected && pathKey(source.path) === key ? source.link : file.link);
              }} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type Metadata = { size?: number; error?: "fileReference.missing" | "fileReference.denied" | "fileReference.unavailable" };

function FileCard({ file, sessionId, onOpenFile, onBack }: Actions & { file: ReplyReference; onBack: () => void }) {
  const { t } = useI18n();
  const { path, description } = file;
  const name = getFileName(path);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const icon = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = icon.current;
    // Avoid probing network shares or loading metadata for offscreen history.
    if (!element || path.startsWith("//")) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void fetch(buildFileMetaUrl(path, { sessionId }), { signal: controller.signal, cache: "no-store", redirect: "error" })
        .then(async response => {
          if (response.status === 404) return { error: "fileReference.missing" } as const;
          if (response.status === 403) return { error: "fileReference.denied" } as const;
          if (!response.ok) throw new Error();
          const { size } = await response.json();
          return { size: typeof size === "number" ? size : undefined };
        })
        .then(result => { if (!controller.signal.aborted) setMetadata(result); })
        .catch(() => { if (!controller.signal.aborted) setMetadata({ error: "fileReference.unavailable" }); });
    });
    observer.observe(element);
    return () => { observer.disconnect(); controller.abort(); };
  }, [path, sessionId]);

  const kind = getFileViewerKind(path);
  const external = kind === "unsupported";
  const [image, setImage] = useState<{ width: number; height: number } | "failed" | null>(null);
  const size = metadata?.size;
  const localImage = kind === "image" && !path.startsWith("//");
  const src = localImage && image !== "failed" && size != null && size > 0 && size <= IMAGE_PREVIEW_MAX_BYTES
    ? getFileApiUrl(path, "read", sessionId) : null;
  const dimensions = image === "failed" ? null : image;
  const { trigger, position } = useImageHover({
    disabled: !localImage || !!anchor || (!!metadata && !src),
    pending: !dimensions,
    imageWidth: dimensions?.width,
    imageHeight: dimensions?.height,
    // Keep the whole card, including its action buttons, outside the preview.
    getAnchor: button => button.parentElement ?? button,
  });
  const subtitle = description || [getFileExt(path).toUpperCase(), size != null && formatFileSize(size)].filter(Boolean).join(" · ");
  const open = () => onOpenFile(path, external ? undefined : { modeHint: "preview" });
  const openTitle = t(external ? "files.openWithDefaultApp" : "files.previewInPiora");
  const back = t("fileCard.toLink", { name });
  return (
    <>
      <button type="button" onClick={open} className={styles.replyDetails} {...trigger}>
        <span ref={icon} className={styles.replyIcon} data-image={kind === "image" || undefined}>
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="" title="" decoding="async" loading="lazy"
              onLoad={({ currentTarget }) => setImage({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
              onError={() => setImage("failed")} />
          ) : <ReplyFileIcon path={path} size={32} />}
        </span>
        <span className={styles.replyLabels}>
          <span className={styles.replyName}>{name}</span>
          <span className={styles.replySubtitle} data-error={!!metadata?.error || undefined}>
            {metadata?.error ? t(metadata.error) : subtitle}
          </span>
        </span>
      </button>
      {src && dimensions && position && createPortal(
        <div className={styles.replyImagePreview} style={position} aria-hidden="true" inert>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="" onError={() => setImage("failed")} />
        </div>, document.body,
      )}
      <button type="button" className={styles.replyBack} title={back} aria-label={back} onClick={onBack}>
        <AliIcon name="arrowup" size={15} />
      </button>
      <div className={styles.replyActions}>
        <button type="button" title={openTitle} onClick={open} className={styles.replyOpen}>
          <AliIcon name={external ? "external-link" : "eye"} size={15} />
          {t(external ? "fileCard.open" : "i18n.preview")}
        </button>
        <button type="button" title={t("files.contextMenu")} aria-label={t("files.contextMenu")}
          aria-expanded={!!anchor} aria-haspopup="menu" className={styles.replyToggle}
          onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
          <AliIcon name="chevron-down" size={15} />
        </button>
        {anchor && <FileCardMenu filePath={path} sessionId={sessionId} onOpenFile={onOpenFile} anchor={anchor} onClose={close} />}
      </div>
    </>
  );
}
