"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { UserMessageText } from "../UserMessageText";

const PREVIEW_LINES = 18;
const PREVIEW_CHARACTERS = 4_800;

function getPreviewSource(text: string) {
  const prefix = text.slice(0, PREVIEW_CHARACTERS);
  let lineBreaks = 0;
  for (const match of prefix.matchAll(/\r\n|\r|\n/g)) {
    if (++lineBreaks === PREVIEW_LINES && match.index + match[0].length < text.length) {
      return { text: prefix.slice(0, match.index), incompleteLastToken: false };
    }
  }
  if (prefix.length === text.length) return { text, incompleteLastToken: false };
  return {
    text: prefix.replace(/[\uD800-\uDBFF]$/u, ""),
    incompleteLastToken: !/\s/.test(text.charAt(prefix.length)),
  };
}

function getVisibleLength(probe: HTMLDivElement, text: string) {
  const { top, height } = probe.getBoundingClientRect();
  const maxHeight = Number.parseFloat(getComputedStyle(probe).lineHeight) * PREVIEW_LINES;
  if (!Number.isFinite(maxHeight) || height <= maxHeight + 0.5) return text.length;

  // A Range needs a text node. Use one only while finding the last character that fits.
  const source = probe.ownerDocument.createTextNode(text);
  probe.append(source);
  try {
    const range = probe.ownerDocument.createRange();
    range.setStart(source, 0);
    let start = 0;
    let end = source.length;
    while (start < end) {
      const middle = Math.ceil((start + end) / 2);
      range.setEnd(source, middle);
      if (range.getBoundingClientRect().bottom <= top + maxHeight + 0.5) start = middle;
      else end = middle - 1;
    }
    return text.slice(0, start).replace(/[\uD800-\uDBFF]$/u, "").trimEnd().length;
  } finally {
    source.remove();
  }
}

export function UserMessageBody({ text, cwd, onOpenFile, expanded, deferred, loading, onToggle }: {
  text: string;
  cwd?: string;
  onOpenFile?: (filePath: string) => void;
  expanded: boolean;
  deferred: boolean;
  loading: boolean;
  onToggle: (button: HTMLButtonElement, anchor: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const preview = useMemo(() => getPreviewSource(text), [text]);
  const [measurement, setMeasurement] = useState<{ text: string; length: number }>();

  useLayoutEffect(() => {
    const probe = probeRef.current;
    if (!probe) return;
    const measure = () => {
      if (!probe.offsetWidth) return;
      const length = getVisibleLength(probe, preview.text);
      setMeasurement(previous => previous?.text === preview.text && previous.length === length ? previous : { text: preview.text, length });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [preview.text]);

  const visibleLength = measurement?.text === preview.text ? measurement.length : preview.text.length;
  const collapsible = deferred || visibleLength < text.length;
  const incompleteLastToken = preview.incompleteLastToken || (deferred && preview.text === text);

  return (
    <>
      <div id={id} ref={bodyRef} className="message-user-body">
        <UserMessageText
          text={expanded ? text : preview.text}
          preview={expanded ? undefined : { length: visibleLength, incompleteLastToken }}
          cwd={cwd}
          onOpenFile={onOpenFile}
        />
        <div className="message-user-preview-measure" aria-hidden="true">
          <div className="message-user-preview-probe" ref={probeRef} data-preview-text={preview.text} />
        </div>
      </div>
      {collapsible && !expanded && <div className="message-user-ellipsis" aria-hidden="true">…</div>}
      {collapsible && (
        <button
          type="button"
          className="message-user-expand"
          aria-controls={id}
          aria-expanded={expanded}
          aria-disabled={loading}
          onClick={event => { if (!loading) onToggle(event.currentTarget, bodyRef.current); }}
        >
          {t(loading ? "chat.loadingLongMessage" : expanded ? "chat.collapseLongMessage" : "chat.expandLongMessage")}
          <AliIcon name="chevron-down" size={12} className="chat-disclosure-chevron" aria-hidden="true" />
        </button>
      )}
    </>
  );
}
