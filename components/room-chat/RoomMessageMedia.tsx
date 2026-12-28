"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getImageMime } from "@/lib/file-types";
import type { RoomMessage } from "@/lib/room-types";
import { AliIcon } from "../AliIcon";
import { MessageImage, MessageImageViewer } from "../MessageImage";
import styles from "../RoomWorkspace.module.css";

export function RoomMessageMedia({ roomId, message, actor }: { roomId: string; message: RoomMessage; actor: string }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<number | null>(null);
  if (!message.images?.length && !message.attachments?.length) return null;
  const source = (kind: "images" | "attachments", i: number) =>
    `/api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(message.id)}/${kind}/${i}?sessionId=${encodeURIComponent(actor)}`;
  const images = message.images?.map((_, i) => source("images", i)) ?? [];
  const attachments = message.attachments?.map((file, i) => ({ file, url: source("attachments", i) })) ?? [];
  const gallery = [...images, ...attachments.filter(({ file }) => getImageMime(file.name)).map(({ url }) => url)];
  const current = selected === null ? undefined : gallery[selected];
  return <>
    {images.length > 0 && <div className={styles.messageImages}>{images.map((src, index) =>
      <MessageImage key={src} src={src} index={index} loading="lazy" onOpen={() => setSelected(index)} />
    )}</div>}
    {attachments.length > 0 && <div className={styles.messageAttachments}>{attachments.map(({ file, url }) => {
      const index = gallery.indexOf(url);
      return index < 0
        ? <a key={url} href={url} download={file.name}><AliIcon name="file" size={16} />{file.name}</a>
        : <span key={url}>
          <button type="button" onClick={() => setSelected(index)}>{file.name}</button>
          <a href={url} download={file.name} aria-label={`${t("files.download")} ${file.name}`}><AliIcon name="download" size={16} /></a>
        </span>;
    })}</div>}
    {current && selected !== null && <MessageImageViewer key={current} src={current} index={selected}
      onClose={() => setSelected(null)}
      onNavigate={gallery.length > 1 ? step => setSelected((selected + step + gallery.length) % gallery.length) : undefined} />}
  </>;
}
