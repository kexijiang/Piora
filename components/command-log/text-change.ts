import type { EditorState } from "@codemirror/state";
import { outputOverlap } from "../../lib/shell/output-overlap.ts";

/** For a normalized live window we know exactly what rolled off the front,
 * even when a build prints thousands of identical lines. */
export function logWindowChange(state: EditorState, output: string, cut: number) {
  const end = state.doc.length;
  const removed = Math.min(end, cut);
  const suffix = output.slice(end - removed);
  if (!removed && !suffix) return null;
  return [
    ...(removed ? [{ from: 0, to: removed }] : []),
    ...(suffix ? [{ from: end, insert: state.toText(suffix) }] : []),
  ];
}

/** Retain the parsed document, selection and viewport over unchanged output.
 * All change ranges use the previous document's normalized coordinates. */
export function commandLogChange(state: EditorState, previous: string, output: string) {
  if (previous === output) return null;
  const to = state.doc.length;
  const append = output.length > previous.length && output.startsWith(previous);
  const keep = append ? previous.length : outputOverlap(previous, output);
  if (append || keep) {
    // CodeMirror already normalized a trailing CR to one line break. A LF
    // arriving in the next chunk finishes that same break.
    const skipLF = previous.endsWith("\r") && output[keep] === "\n";
    const suffix = output.slice(keep + (skipLF ? 1 : 0));
    const add = suffix ? { from: to, to, insert: state.toText(suffix) } : null;
    if (append) return add;
    const cut = previous.length - keep;
    // When a cut splits CRLF, the retained LF still needs the normalized break.
    const splitBreak = previous[cut - 1] === "\r" && output[0] === "\n";
    const remove = state.toText(previous.slice(0, cut - (splitBreak ? 1 : 0))).length;
    if (!remove) return add;
    const drop = { from: 0, to: remove };
    return add ? [drop, add] : drop;
  }
  const insert = state.toText(output);
  return insert.eq(state.doc) ? null : { from: 0, to, insert };
}
