"use client";
import { useImageHover } from "@/hooks/useImageHover";
import { createPortal } from "react-dom";
import type { ClipboardBridge, ClipboardItem } from "@/desktop/src/clipboard-types";
import { ClipboardImage } from "./ClipboardPreview";
import styles from "./ClipboardWorkspace.module.css";

export function ClipboardImageHover({ item, bridge, className, disabled }: {
  item: ClipboardItem; bridge: ClipboardBridge; className: string; disabled: boolean;
}) {
  const { trigger, position } = useImageHover({ disabled, imageWidth: item.image?.width, imageHeight: item.image?.height });

  return <span className={className} {...trigger}>
    <ClipboardImage bridge={bridge} id={item.id} title={item.title} thumbnail />
    {position ? createPortal(
      <div className={styles.imageHoverPreview} style={position} data-clipboard-image-hover={item.id} aria-hidden="true" inert>
        <ClipboardImage key={item.id} bridge={bridge} id={item.id} title={item.title} showRetry={false} />
      </div>, document.body,
    ) : null}
  </span>;
}
