import type { Blueprint } from "./types.ts";

// Only an explicit final output may be forwarded. In particular a skipped
// final report must never expose the search results that came before it.
export const shareableResult = (spec: Blueprint) => {
  const last = spec.steps.at(-1);
  return !!last && ["text","record","report","calculate","prompt","agent"].includes(last.kind) && !!last.text.trim();
};
export const localReceiver = (spec: Blueprint) =>
  spec.steps.length > 0 && spec.steps.every(step => ["text","calculate","report","record"].includes(step.kind));
export const relayFields = (spec: Blueprint) => spec.fields.filter(field => field.kind === "multiline");
