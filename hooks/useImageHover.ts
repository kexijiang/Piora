"use client";

import { useCallback, useEffect, useState, type PointerEvent } from "react";

function previewPosition(anchor: DOMRect, imageWidth?: number, imageHeight?: number) {
  const margin = 12, gap = 12, frame = 18;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const rightSpace = viewportWidth - margin - anchor.right - gap;
  const leftSpace = anchor.left - gap - margin;
  let maxWidth = Math.min(720, viewportWidth - margin * 2);
  const verticalSpace = Math.max(anchor.top - gap - margin, viewportHeight - margin - anchor.bottom - gap);
  const side = Math.max(rightSpace, leftSpace) >= Math.min(320, maxWidth)
    ? rightSpace >= leftSpace ? "right" : "left" : null;
  if (side) maxWidth = Math.min(maxWidth, side === "right" ? rightSpace : leftSpace);
  const maxHeight = Math.min(560, side ? viewportHeight - margin * 2 : verticalSpace);
  const ratio = imageWidth && imageHeight ? imageWidth / imageHeight : 4 / 3;
  if (maxHeight <= frame || maxWidth <= frame) return null;
  const imageAreaHeight = Math.min(maxHeight - frame, (maxWidth - frame) / ratio);
  const width = imageAreaHeight * ratio + frame;
  const height = imageAreaHeight + frame;
  const left = side === "right" ? anchor.right + gap : side === "left" ? anchor.left - gap - width : (viewportWidth - width) / 2;
  const top = side ? anchor.top + (anchor.height - height) / 2
    : anchor.bottom + gap + height <= viewportHeight - margin ? anchor.bottom + gap : anchor.top - gap - height;
  return {
    left: Math.max(margin, Math.min(viewportWidth - margin - width, left)),
    top: Math.max(margin, Math.min(viewportHeight - margin - height, top)), width, height,
  };
}

export function useImageHover({ disabled, pending = false, imageWidth, imageHeight, getAnchor }: {
  disabled: boolean;
  pending?: boolean;
  imageWidth?: number;
  imageHeight?: number;
  getAnchor?: (target: HTMLElement) => HTMLElement;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<ReturnType<typeof previewPosition>>(null);
  const hide = useCallback(() => { setAnchor(null); setPosition(null); }, []);

  useEffect(() => {
    if (!anchor || disabled) return;
    // Track a hover that begins while the image is loading, including cancellation.
    let visible = false;
    const timer = pending ? undefined : setTimeout(() => {
      if (!anchor.isConnected) return;
      const next = previewPosition(anchor.getBoundingClientRect(), imageWidth, imageHeight);
      visible = !!next;
      setPosition(next);
    }, 180);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (visible) {
        event.preventDefault();
        event.stopPropagation();
      }
      hide();
    };
    // The list is virtualized: scrolling can replace the hovered row without
    // a pointerleave event. Only the hovered image installs these listeners.
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [anchor, disabled, pending, hide, imageWidth, imageHeight]);

  useEffect(() => { if (disabled) hide(); }, [disabled, hide]);

  return {
    position: disabled ? null : position,
    trigger: {
      onPointerEnter(event: PointerEvent<HTMLElement>) {
        if (disabled || event.pointerType === "touch") return;
        setPosition(null);
        setAnchor(getAnchor?.(event.currentTarget) ?? event.currentTarget);
      },
      onPointerLeave: hide,
      onPointerCancel: hide,
    },
  };
}
