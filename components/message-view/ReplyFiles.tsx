"use client";

import { useCallback, useContext, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { TurnFileContext } from "./TurnFileContext";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useImageHover } from "@/hooks/useImageHover";
import { getFileApiUrl, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import type { OpenFileReference } from "@/lib/file-references";
import { getFileExt, fileCapabilities, IMAGE_PREVIEW_MAX_BYTES } from "@/lib/file-types";
import { AliIcon } from "../AliIcon";
import { FileCardMenu } from "../ChatContentContextMenu";
import { formatFileSize } from "../chat-input/shared";
import { focusReference, replyCardKey, ReplyFileContext, ReplyFileIcon, type ReplyReference } from "./ReplyFileLink";
import { useReplyFileTarget } from "./useReplyFileTarget";
import styles from "./ReplyFiles.module.css";

type Actions = { cwd?: string; sessionId?: string; onOpenFile: OpenFileReference };
type CardHandle = { focus: () => void; open: () => void };

const MAX_VISIBLE_REPLY_FILES = 4;

// Collect the actual rendered references, including worker-rendered long replies.
// One provider spans all text blocks and stays mounted through streaming settlement.
export function ReplyFiles({ children, cwd, sessionId, onOpenFile }: Partial<Actions> & { children: ReactNode }) {
  const { locale } = useI18n();
  const [references, setReferences] = useState<ReplyReference[]>([]);
  const [expanded, setExpanded] = useState(false);
  const cards = useRef(new Map<string, CardHandle>());
  const origin = useRef<{ key: string; link: HTMLAnchorElement } | null>(null);
  const filesRef = useRef<Array<[string, ReplyReference]>>([]);
  const context = useMemo(() => ({
    register(item: ReplyReference) {
      setReferences(current => [...current, item]);
      return () => setReferences(current => current.filter(other => other !== item));
    },
    showCard(key: string, link: HTMLAnchorElement | null) {
      origin.current = link ? { key, link } : null;
      const index = filesRef.current.findIndex(([itemKey]) => itemKey === key);
      if (index >= MAX_VISIBLE_REPLY_FILES) {
        setExpanded(true);
        requestAnimationFrame(() => cards.current.get(key)?.focus());
      } else {
        cards.current.get(key)?.focus();
      }
    },
    openFile(key: string) { cards.current.get(key)?.open(); },
  }), []);
  const files = useMemo(() => {
    const unique = new Map<string, ReplyReference>();
    for (const item of references) {
      const key = replyCardKey(item.path, item.paths);
      const previous = unique.get(key);
      if (!previous) unique.set(key, item);
      else if (!previous.description && item.description) unique.set(key, { ...previous, description: item.description });
    }
    return [...unique];
  }, [references]);
  filesRef.current = files;
  const hiddenCount = Math.max(0, files.length - MAX_VISIBLE_REPLY_FILES);
  const visibleFiles = expanded || hiddenCount === 0 ? files : files.slice(0, MAX_VISIBLE_REPLY_FILES);
  const isZh = locale === "zh-CN";
  return (
    <div className="message-assistant-blocks">
      <ReplyFileContext.Provider value={onOpenFile ? context : null}>
        {children}
      </ReplyFileContext.Provider>
      {onOpenFile && files.length > 0 && (
        <div className={styles.replyFiles}>
          {visibleFiles.map(([key, file]) => (
            <FileCard key={`${sessionId}:${cwd}:${key}:${!!file.paths}:${!!file.bare}`} file={file} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile}
              handleRef={handle => { if (handle) cards.current.set(key, handle); else cards.current.delete(key); }}
              onBack={() => {
                const source = origin.current;
                focusReference(source?.link.isConnected && source.key === key ? source.link : file.link);
              }} />
          ))}
          {hiddenCount > 0 && (
            <button type="button" className={styles.replyMore} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              <AliIcon name="chevron-down" size={14} />
              {expanded
                ? (isZh ? "收起文件" : "Show fewer files")
                : (isZh ? `展开其余 ${hiddenCount} 个文件` : `Show ${hiddenCount} more ${hiddenCount === 1 ? "file" : "files"}`)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type CardAction = "open" | "inline" | HTMLButtonElement;

function FileCard({ file, cwd, sessionId, onOpenFile, onBack, handleRef }: Actions & {
  file: ReplyReference; onBack: () => void; handleRef: Ref<CardHandle>;
}) {
  const { t } = useI18n();
  const { entryId } = useContext(TurnFileContext);
  const { element, metadata, resolve } = useReplyFileTarget(file.path, file.recoverMissing ? cwd : undefined, sessionId,
    { paths: file.paths, bare: file.bare, entryId });
  const path = metadata?.path ?? file.path;
  const [choosing, setChoosing] = useState<CardAction | null>(null);
  const name = getFileName(path);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);

  const access = metadata?.error ? "denied" : metadata?.access;
  const { viewer: kind, canSystemOpen } = fileCapabilities(path, access);
  const external = kind === "unsupported";
  const optionsOnly = external && (!canSystemOpen || typeof window === "undefined" || !window.piDesktop?.openPath);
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
  const subtitle = metadata?.error ? t(metadata.error)
    : metadata?.choices ? t("fileReference.choose")
      : file.description || [getFileExt(path).toUpperCase(), size != null && formatFileSize(size)].filter(Boolean).join(" · ");
  const perform = async (action: CardAction, selected?: string) => {
    const target = await resolve(selected);
    if (!target) return;
    setChoosing(target.choices ? action : null);
    if (target.choices || (target.error && typeof action === "string")) {
      focusReference(element.current);
      return;
    }
    if (typeof action !== "string") setAnchor(action);
    else {
      const capabilities = fileCapabilities(target.path, target.access);
      onOpenFile(target.path, {
        sourceSessionId: sessionId ?? null,
        ...(action === "open" && capabilities.canPreview ? { modeHint: "preview" } : {}),
        ...(!capabilities.canPreview && (!capabilities.canSystemOpen || !window.piDesktop?.openPath) ? { preferBuiltIn: true } : {}),
      });
    }
  };
  useImperativeHandle(handleRef, () => ({
    focus: () => focusReference(element.current),
    open: () => { void perform("inline"); },
  }));
  const open = () => { void perform("open"); };
  const openTitle = metadata?.error ? t(metadata.error) : t(optionsOnly ? "files.contextMenu" : external ? "files.openWithDefaultApp" : "files.previewInPiora");
  const back = t("fileCard.toLink", { name });
  return (
    <div ref={element} tabIndex={-1} className={styles.replyCard} title={path} data-chat-file-path={path} data-chat-file-access={access}
      data-file-unresolved={metadata?.choices || (!metadata && file.bare && file.paths?.length !== 1) ? "true" : undefined}>
      <button type="button" onClick={open} className={styles.replyDetails} {...trigger}>
        <span className={styles.replyIcon} data-image={kind === "image" || undefined}>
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
            {subtitle}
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
        <button type="button" title={openTitle} disabled={!!metadata?.error} onClick={open} className={styles.replyOpen}>
          <AliIcon name={external ? "external-link" : "eye"} size={15} />
          {t(optionsOnly ? "files.fileOptions" : external ? "fileCard.open" : "i18n.preview")}
        </button>
        <button type="button" title={t("files.contextMenu")} aria-label={t("files.contextMenu")}
          aria-expanded={!!anchor} aria-haspopup="menu" className={styles.replyToggle}
          onClick={event => anchor ? close() : void perform(event.currentTarget)}>
          <AliIcon name="chevron-down" size={15} />
        </button>
        {anchor && <FileCardMenu access={access} filePath={path} sessionId={sessionId} onOpenFile={onOpenFile} anchor={anchor} onClose={close} />}
      </div>
      {choosing && metadata?.choices && (
        <div role="group" aria-label={t("fileReference.choose")} className={styles.replyChoices}>
          {metadata.choices.truncated && <p>{t("fileReference.truncated")}</p>}
          {metadata.choices.matches.map(match => (
            <button type="button" key={match} title={match} onClick={() => void perform(choosing, match)}>
              {getRelativeFilePath(match, cwd)}
            </button>
          ))}
          <button type="button" onClick={() => setChoosing(null)}>{t("i18n.close")}</button>
        </div>
      )}
    </div>
  );
}
