import type { Binding, Blueprint } from "../types.ts";
import { parseSpec, slotPattern, StudioError } from "../validation.ts";

export const sourceLimit = 10_000;
export const placementLimit = 128;
export interface Range { start: number; end: number }
export interface Blank { name: string; places: Range[] }
export type Output = "text" | "prompt";
export type Part = { text: string; name?: undefined } | { name: string; text?: undefined };

const overlaps = (a: Range, b: Range) => a.start < b.end && a.end > b.start;

function valid(range: Range, boundaries: Set<number>) {
  return range.start < range.end && boundaries.has(range.start) && boundaries.has(range.end);
}

// DOM selection offsets count UTF-16 units, including the two halves of
// emoji. A repeated literal must also end on a whole grapheme.
function boundaries(text: string) {
  const result = new Set([text.length]);
  for (const { index } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) result.add(index);
  return result;
}

/** The user's particular occurrence wins even for overlapping literals.
 * Resolve remaining non-overlapping matches from left to right. */
export function occurrences(text: string, selected: Range, blanks: readonly Blank[]) {
  if (!text || text.length > sourceLimit) return [];
  const edges = boundaries(text);
  const occupied = blanks.flatMap(blank => blank.places);
  if (!valid(selected, edges) || occupied.some(range => overlaps(range, selected))) return [];
  const literal = text.slice(selected.start, selected.end);
  if (!literal.trim()) return [];
  const matches = [selected];
  for (let pos = 0; pos < text.length;) {
    const start = text.indexOf(literal, pos);
    if (start === -1) break;
    const item = { start, end: start + literal.length };
    if (valid(item, edges) && !overlaps(item, selected) && !occupied.some(range => overlaps(range, item))) {
      matches.push(item);
      pos = item.end;
    } else pos = start + 1;
  }
  return matches;
}

export function invalidName(name: string, blanks: readonly Blank[]) {
  const value = name.trim();
  if (!value || value.length > 40 || value.startsWith("@") || /[{}\r\n\0]/.test(value) || value in Object.prototype) return "name";
  if (blanks.some(blank => blank.name === value)) return "duplicate";
}

/** Rebase marks around one browser edit. Anchor the unchanged suffix at
 * the post-input caret, since repeated literals make a text-only diff
 * ambiguous. Decline edits to marked graphemes instead of exposing them. */
export function revise(text: string, next: string, caret: number, blanks: Blank[]): Blank[] | undefined {
  if (!blanks.length || text === next) return blanks;
  if (next.length > sourceLimit || !Number.isInteger(caret) || caret < 0 || caret > next.length) return;
  const delta = next.length - text.length;
  const end = caret - delta;
  if (end < 0 || text.slice(end) !== next.slice(caret)) return;
  let start = 0;
  const common = Math.min(caret, end);
  while (start < common && text[start] === next[start]) start++;
  const edges = boundaries(next);
  const result: Blank[] = [];
  for (const { name, places } of blanks) {
    const moved: Range[] = [];
    for (const place of places) {
      if (place.start < end && place.end > start) return;
      const shift = place.start >= end ? delta : 0;
      const range = { start: place.start + shift, end: place.end + shift };
      if (!valid(range, edges)) return;
      moved.push(range);
    }
    result.push({ name, places: moved });
  }
  return result;
}

/** Original strings never become field defaults or examples. Only the
 * remaining literal parts become step text. Joining never uses replacement
 * string syntax, so user-provided dollar signs and backslashes stay literal. */
export function parts(text: string, blanks: readonly Blank[]): Part[] {
  const positions = blanks.flatMap(blank => blank.places.map(item => ({ ...item, name: blank.name })));
  positions.sort((a, b) => a.start - b.start);
  const result: Part[] = [];
  let at = 0;
  for (const { start, end, name } of positions) {
    if (start < at || start >= end || end > text.length) throw new StudioError("selection");
    if (start > at) result.push({ text: text.slice(at, start) });
    result.push({ name });
    at = end;
  }
  if (at < text.length) result.push({ text: text.slice(at) });
  return result;
}

export function compileFill(text: string, blanks: readonly Blank[], title: string, mode: Output, language: Binding["language"]): Blueprint {
  if (!text.trim() || text.length > sourceLimit || !blanks.length || blanks.length > 24) throw new StudioError("bounds");
  const edges = boundaries(text);
  let total = 0;
  const fields = blanks.map(({ name, places }, i) => {
    const issue = invalidName(name, blanks.slice(0, i));
    if (issue || name.trim() !== name) throw new StudioError(issue || "name");
    if (!places.length || !places.every(p => valid(p, edges))) throw new StudioError("selection");
    const original = text.slice(places[0].start, places[0].end);
    if (!original.trim() || places.some(p => text.slice(p.start, p.end) !== original)) throw new StudioError("selection");
    total += places.length;
    if (total > placementLimit) throw new StudioError("placements");
    const kind = original.length > 500 || /[\r\n]/.test(original) ? "multiline" : "text";
    return { name, kind, required: true };
  });
  const positions = new Map<number, string>();
  let template = "";
  for (const part of parts(text, blanks)) {
    if (part.name !== undefined) {
      positions.set(template.length, part.name);
      template += "{{" + part.name + "}}";
    } else template += part.text;
  }
  if (template.length > sourceLimit) throw new StudioError("size");
  // Pasted examples are data. Never silently activate e.g. {{@rows}},
  // {{@event}} or a second spelling of a marked field.
  for (const match of template.matchAll(slotPattern)) {
    if (positions.get(match.index) !== match[1]) throw new StudioError("placeholder");
    positions.delete(match.index);
  }
  if (positions.size) throw new StudioError("placeholder");
  const zh = language === "zh-CN";
  const local = mode === "text";
  if (!local && mode !== "prompt") throw new StudioError("mode");
  return parseSpec({
    title: title.trim() || (zh ? "我的填空模板" : "My fill-in template"),
    description: "", icon: local ? "pen" : "spark", fields,
    steps: [{
      kind: mode, text: template,
      title: local ? (zh ? "套用模板" : "Fill template") : (zh ? "生成回复" : "Generate reply"),
    }],
  });
}
