import type { CSSProperties } from "react";
import { applyAnsiCodes } from "../ansi.ts";
import { MAX_INLINE_BASH_OUTPUT_BYTES } from "../shell/output-limits.ts";
import type { BackgroundTaskOutputSlice } from "./types";

export const LIVE_LOG_READ_BYTES = 512 * 1024;
const LIVE_LOG_WINDOW_BYTES = 2 * LIVE_LOG_READ_BYTES;

interface Span {
  from: number;
  to: number;
  style: CSSProperties;
}

/** Display offsets count normalized UTF-16 characters, independently of the
 * file cursor. A new generation means there is no shared text to retain. */
export interface LogLayout {
  generation: object;
  start: number;
  spans: readonly Span[];
}

// Hold unfinished escape sequences across polls. A malformed control must
// never swallow subsequent lines or grow the carry buffer indefinitely.
const incomplete = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b\r\n]*\x1b?)?$/;
const escapes = /\x1b(?:\]([^\x07\x1b\r\n]*)(?:\x07|\x1b\\)|\[([0-?]*)[ -/]*([@-~])|[@-Z\\-_])/g;

export function createTaskLogBuffer(full: boolean) {
  let nextOffset: number | undefined;
  let content = "";
  let style: CSSProperties = {};
  let pending = "";
  let afterCR = false;
  let layout: LogLayout = { generation: {}, start: 0, spans: [] };
  const chunks: { offset: number; start: number }[] = [];

  function append(slice: BackgroundTaskOutputSlice) {
    // A burst larger than the read budget jumps straight to the tail. Never
    // splice stale text, a partial escape or a previous colour across that gap.
    if (slice.offset !== nextOffset) {
      content = pending = "";
      style = {};
      afterCR = false;
      chunks.length = 0;
      layout = { generation: {}, start: 0, spans: [] };
    }
    nextOffset = slice.nextOffset;
    const tooLarge = Boolean(slice.tooLarge) || (full && slice.size > MAX_INLINE_BASH_OUTPUT_BYTES);
    const limit = full && !tooLarge ? MAX_INLINE_BASH_OUTPUT_BYTES : LIVE_LOG_WINDOW_BYTES;
    const start = layout.start + content.length;
    let raw = pending + slice.content;
    pending = "";
    if (raw.includes("\x1b")) {
      const tail = incomplete.exec(raw)?.[0];
      if (tail) {
        if (tail.length <= 1024) pending = tail;
        raw = raw.slice(0, -tail.length);
      }
    }
    if (afterCR && raw.startsWith("\n")) raw = raw.slice(1);
    if (slice.content) afterCR = raw.endsWith("\r");
    raw = raw.replace(/\r\n?/g, "\n");

    const spans: Span[] = [];
    let added = "";
    const emit = (text: string) => {
      if (!text) return;
      const from = start + added.length;
      added += text;
      if (Object.keys(style).length) spans.push({ from, to: from + text.length, style });
    };
    let cursor = 0;
    for (const match of raw.matchAll(escapes)) {
      emit(raw.slice(cursor, match.index));
      if (match[3] === "m" && /^[\d;]*$/.test(match[2])) {
        style = applyAnsiCodes(style, match[2].split(";").map(Number));
      }
      cursor = match.index + match[0].length;
    }
    emit(raw.slice(cursor));

    if (nextOffset > slice.offset) chunks.push({ offset: slice.offset, start });
    // Drop whole reads, so a trim never splits a character or a style range.
    while (chunks.length > 1 && nextOffset - chunks[0].offset > limit) chunks.shift();
    const first = chunks[0];
    const cut = (first?.start ?? start) - layout.start;
    if (added || cut) {
      content = content.slice(cut) + added;
      const retained = cut ? layout.spans.filter(span => span.from >= first.start) : layout.spans;
      layout = { generation: layout.generation, start: layout.start + cut, spans: retained.concat(spans) };
    }
    return {
      content, layout, size: slice.size, tooLarge,
      truncated: slice.truncated || (first?.offset ?? slice.offset) > 0,
    };
  }
  return { append, get nextOffset() { return nextOffset; } };
}
