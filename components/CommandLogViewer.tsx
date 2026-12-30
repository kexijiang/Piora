"use client";

import { defaultKeymap } from "@codemirror/commands";
import { search, searchKeymap, openSearchPanel, setSearchQuery, SearchQuery, findNext } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, drawSelection, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { isCommandErrorLine } from "@/lib/command-execution";
import type { LogLayout } from "@/lib/background-tasks/live-log";
import { logAnsiMarks, setLogLayout } from "./command-log/ansi-marks";
import { commandLogChange, logWindowChange } from "./command-log/text-change";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// Decorate only visible lines so large, streaming logs remain inexpensive.
function errorLines(view: EditorView) {
  const ranges = [];
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      if (line.from !== last && isCommandErrorLine(line.text)) ranges.push(Decoration.line({ class: "command-log-error-line" }).range(line.from));
      last = line.from;
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }
  return Decoration.set(ranges);
}
const commandErrors = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations = errorLines(view); }
  update(update: import("@codemirror/view").ViewUpdate) {
    if (update.docChanged || update.viewportChanged) this.decorations = errorLines(update.view);
  }
}, { decorations: plugin => plugin.decorations });

interface Props {
  output: string;
  logLayout?: LogLayout;
  wrap: boolean;
  streaming?: boolean;
  searchText?: string;
  searchRequest?: number;
  endRequest?: number;
  ariaLabel: string;
  onFollowChange?: (following: boolean) => void;
  onOverflowChange?: (overflows: boolean) => void;
}

function scrollLogToEnd(view: EditorView) {
  view.requestMeasure({
    read: () => Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight),
    write: (top) => { view.scrollDOM.scrollTop = top; },
  });
}

export function CommandLogViewer({ output, logLayout, wrap, streaming = false, searchText = "", searchRequest = 0, endRequest = 0, ariaLabel, onFollowChange, onOverflowChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const followingRef = useRef(streaming);
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const outputRef = useRef(output);
  const appliedOutput = useRef(output);
  const appliedLayout = useRef<LogLayout | undefined>(undefined);
  outputRef.current = output;
  const onFollowChangeRef = useRef(onFollowChange);
  const initialOptionsRef = useRef({ wrap, streaming });
  onFollowChangeRef.current = onFollowChange;
  const onOverflowChangeRef = useRef(onOverflowChange);
  onOverflowChangeRef.current = onOverflowChange;
  const [wrapCompartment] = useState(() => new Compartment());

  // Mount synchronously during layout so expanding a command card measures its
  // real log height in the same frame instead of popping from 40px after paint.
  useIsomorphicLayoutEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: outputRef.current,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ "aria-label": ariaLabel, "aria-multiline": "true", spellcheck: "false" }),
          lineNumbers(),
          commandErrors,
          logAnsiMarks,
          highlightSpecialChars(),
          drawSelection(),
          search({ top: true }),
          keymap.of([...searchKeymap, ...defaultKeymap]),
          wrapCompartment.of(initialOptionsRef.current.wrap ? EditorView.lineWrapping : []),
          EditorView.domEventHandlers({
            scroll(_event, current) {
              const scroll = current.scrollDOM;
              const next = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 8;
              if (followingRef.current !== next) {
                followingRef.current = next;
                onFollowChangeRef.current?.(next);
              }
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    appliedOutput.current = outputRef.current;
    appliedLayout.current = undefined;
    onOverflowChangeRef.current?.(view.scrollDOM.scrollHeight > view.scrollDOM.clientHeight + 1);
    // Observe both viewport and content: wrapping, streamed lines and container
    // resizing can all turn a short log into a scrollable one.
    const observer = new ResizeObserver(() => {
      onOverflowChangeRef.current?.(view.scrollDOM.scrollHeight > view.scrollDOM.clientHeight + 1);
      if (streamingRef.current && followingRef.current) {
        const maxScrollTop = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
        if (Math.abs(view.scrollDOM.scrollTop - maxScrollTop) > 0.5) {
          view.scrollDOM.scrollTop = maxScrollTop;
        }
      }
    });
    observer.observe(view.scrollDOM);
    observer.observe(view.contentDOM);
    // Scroll only CodeMirror's own scroller; CodeMirror's built-in scroll-into-view
    // walks outer ancestors and jumps the conversation viewport when expanding a live card.
    if (initialOptionsRef.current.streaming) {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.scrollDOM.scrollTop = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
      scrollLogToEnd(view);
    }
    return () => { observer.disconnect(); viewRef.current = null; view.destroy(); };
  }, [ariaLabel, wrapCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const previous = appliedLayout.current;
    const changes = logLayout && previous?.generation === logLayout.generation
      ? logWindowChange(view.state, output, logLayout.start - previous.start)
      : commandLogChange(view.state, appliedOutput.current, output);
    appliedOutput.current = output;
    appliedLayout.current = logLayout;
    if (!changes && previous === logLayout) return;
    const follow = (streaming || !!logLayout) && followingRef.current;
    const changeSet = view.state.changes(changes ?? []);
    view.dispatch({
      changes: changeSet,
      effects: previous !== logLayout ? setLogLayout.of(logLayout) : undefined,
      ...(follow ? { selection: { anchor: changeSet.newLength } } : {}),
    });
    if (follow) scrollLogToEnd(view);
  }, [ariaLabel, logLayout, output, streaming]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, wrapCompartment]);

  useEffect(() => {
    if (!searchRequest) return;
    const view = viewRef.current;
    if (!view) return;
    if (searchText) {
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: searchText, caseSensitive: false })) });
      findNext(view);
    }
    openSearchPanel(view);
    view.focus();
  }, [searchRequest, searchText]);

  useEffect(() => {
    if (!endRequest) return;
    const view = viewRef.current;
    if (!view) return;
    followingRef.current = true;
    onFollowChangeRef.current?.(true);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    // Jump only CodeMirror's own viewport without scrolling outer ancestors.
    scrollLogToEnd(view);
    view.contentDOM.focus({ preventScroll: true });
  }, [endRequest]);

  return <div ref={hostRef} className="command-log-editor" />;
}
