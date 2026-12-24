"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getFileName } from "@/lib/file-paths";
import { DOCX_PREVIEW_MAX_BYTES, getFileExt, IMAGE_PREVIEW_MAX_BYTES } from "@/lib/file-types";
import { formatDuration, getFileApiUrl, ReadOnlyNotice, type FileViewerProps } from "./shared";
import { PreviewMessage, PreviewShell } from "./PreviewShell";
import { WorkbookViewer } from "./TableViewer";
import styles from "./PreviewShell.module.css";
import { PptxViewer } from "./PptxViewer";

export function ImageViewer(props: FileViewerProps) {
  if (props.active === false) return null;
  return <PreviewShell {...props} watch>
    {meta => meta.size > IMAGE_PREVIEW_MAX_BYTES ? <PreviewMessage message="files.previewTooLarge" />
      : <ImageContent key={meta.version} {...props} version={meta.version} />}
  </PreviewShell>;
}

function ImageContent({ filePath, sourceSessionId, version }: FileViewerProps & { version: number }) {
  const [dimensions, setDimensions] = useState("");
  const [failed, setFailed] = useState(false);
  if (failed) return <PreviewMessage message="files.imageFailed" />;
  return <>
    <ReadOnlyNotice />
    <div className={styles.image}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={getFileApiUrl(filePath, "read", sourceSessionId, version ? { v: version } : undefined)}
        alt={getFileName(filePath)}
        onLoad={({ currentTarget }) => setDimensions(currentTarget.naturalWidth + " × " + currentTarget.naturalHeight)}
        onError={() => setFailed(true)}
      />
    </div>
    <div className={styles.summary}>{getFileExt(filePath)} · {dimensions}</div>
  </>;
}

export function MediaViewer(props: FileViewerProps & { video: boolean }) {
  if (props.active === false) return null;
  return <PreviewShell {...props} watch>
    {meta => <MediaPlayer key={meta.version} {...props} version={meta.version} mime={meta.mime} />}
  </PreviewShell>;
}

function MediaPlayer({ filePath, sourceSessionId, video, mime, version }: FileViewerProps & { video: boolean; mime: string; version: number }) {
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  const [noVideo, setNoVideo] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const { t } = useI18n();
  const src = getFileApiUrl(filePath, "read", sourceSessionId, version ? { v: version } : undefined);

  useEffect(() => {
    const player = videoRef.current ?? audioRef.current;
    if (!player) return;
    setError("");
    setDuration(0);
    setNoVideo(false);
    if (!player.canPlayType(mime)) {
      setError("files.mediaUnsupported");
      return;
    }
    const failed = () => {
      const code = player.error?.code;
      if (code === MediaError.MEDIA_ERR_ABORTED) return;
      setError(code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || code === MediaError.MEDIA_ERR_DECODE
        ? "files.mediaUnsupported" : "files.mediaFailed");
    };
    const loaded = () => {
      if (player instanceof HTMLVideoElement) setNoVideo(!player.videoWidth);
      setDuration(player.duration);
    };
    player.addEventListener("error", failed);
    player.addEventListener("loadedmetadata", loaded);
    player.src = src;
    return () => {
      player.removeEventListener("error", failed);
      player.removeEventListener("loadedmetadata", loaded);
      player.pause();
      player.removeAttribute("src");
      player.load();
    };
  }, [mime, src]);

  return <>
    {error && <PreviewMessage message={error} />}
    {noVideo && <div className={styles.notice}>{t("files.noVideoTrack")}</div>}
    <div className={styles.media} style={error ? { display: "none" } : undefined}>
      {video
        ? <video ref={videoRef} controls playsInline preload="metadata" aria-label={getFileName(filePath)} />
        : <audio ref={audioRef} controls preload="metadata" aria-label={getFileName(filePath)} />}
    </div>
    {!!duration && !error && <div className={styles.summary}>{mime} · {formatDuration(duration)}</div>}
  </>;
}

export function DocumentViewer(props: FileViewerProps) {
  const ext = getFileExt(props.filePath);
  if (ext === "xlsx") {
    return <WorkbookViewer key={JSON.stringify([props.filePath, props.sourceSessionId])} {...props} />;
  }
  if (ext === "pptx" || ext === "ppt") {
    return <PptxViewer key={JSON.stringify([props.filePath, props.sourceSessionId])} {...props} />;
  }
  return <FrameDocumentViewer {...props} />;
}

function FrameDocumentViewer(props: FileViewerProps) {
  const { t } = useI18n();
  if (props.active === false) return null;
  const { filePath, sourceSessionId } = props;
  const isPdf = getFileExt(filePath) === "pdf";
  return <PreviewShell {...props} watch>
    {({ size, version }) => !isPdf && size > DOCX_PREVIEW_MAX_BYTES
      ? <PreviewMessage message="files.previewTooLarge" />
      : <>
        <ReadOnlyNotice />
        <iframe
          key={version}
          src={getFileApiUrl(filePath, isPdf ? "read" : "preview", sourceSessionId, version ? { v: version } : undefined)}
          sandbox={isPdf ? undefined : ""}
          title={t("i18n.previewFile", { file: getFileName(filePath) })}
          style={{ flex: 1, minHeight: 0, width: "100%", border: "none", background: isPdf ? "var(--file-panel-surface, var(--bg))" : "#eef1f5" }}
        />
      </>}
  </PreviewShell>;
}
