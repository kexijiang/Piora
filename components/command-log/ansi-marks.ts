import { StateEffect } from "@codemirror/state";
import { Decoration, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { LogLayout } from "@/lib/background-tasks/live-log";

export const setLogLayout = StateEffect.define<LogLayout | undefined>();

// Only instantiate CodeMirror decorations for the viewport, even when a
// build emits several colour changes on every line of a multi-MB file.
function visibleMarks(view: EditorView, layout: LogLayout | undefined) {
  if (!layout?.spans.length) return Decoration.none;
  const { spans, start } = layout;
  const marks = [];
  for (const { from, to } of view.visibleRanges) {
    let lo = 0, hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (spans[mid].to <= from + start) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < spans.length && spans[i].from < to + start; i++) {
      const span = spans[i];
      const { color, backgroundColor, fontWeight, fontStyle, textDecoration, opacity } = span.style;
      const style = [
        color && "color:" + color,
        backgroundColor && "background-color:" + backgroundColor,
        fontWeight && "font-weight:" + fontWeight,
        fontStyle && "font-style:" + fontStyle,
        textDecoration && "text-decoration:" + textDecoration,
        opacity && "opacity:" + opacity,
      ].filter(Boolean).join(";");
      const left = Math.max(from, span.from - start);
      const right = Math.min(to, span.to - start);
      if (left < right) marks.push(Decoration.mark({ attributes: { style } }).range(left, right));
    }
  }
  return Decoration.set(marks);
}

export const logAnsiMarks = ViewPlugin.fromClass(class {
  layout?: LogLayout;
  decorations = Decoration.none;
  update(update: ViewUpdate) {
    let changed = false;
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(setLogLayout)) {
          this.layout = effect.value;
          changed = true;
        }
      }
    }
    if (changed || update.viewportChanged || update.docChanged) {
      this.decorations = visibleMarks(update.view, this.layout);
    }
  }
}, { decorations: plugin => plugin.decorations });
