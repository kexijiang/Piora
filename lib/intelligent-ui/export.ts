import type { SessionEntry } from "../types";
import { cardValues } from "./card";
import { cardBlocks, restoredInputs, snapshot } from "./snapshot";
import { historyBranchKey, historyPath } from "../session-history";
import { parseJsonWithinLimit } from "../bounded-json";

type Edits = Record<string, unknown>;

function asText(view: ReturnType<typeof snapshot>, chinese: boolean) {
  const lines = [view.title, view.summary,
    ...view.inputs.map(field => field.label + " = " + (field.choice ?? field.value)),
    ...view.results.map(row => row.label + " = " + (row.value === null ? "—" : [row.value, row.unit].filter(Boolean).join(" "))),
    chinese ? "离线快照，控件、工具操作和动画不可用。" : "Offline snapshot. Controls, tools and animation are unavailable."];
  const text = lines.join("\n");
  const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)));
  return fence + "text\n" + text + "\n" + fence;
}

export function exportCards(sessionId: string, entries: SessionEntry[], edits: Edits, chinese: boolean, selected?: Set<string>) {
  const cards: Array<ReturnType<typeof snapshot> & { entryId: string; id: string }> = [];
  const projected = entries.map(entry => {
    if (entry.type !== "message" || entry.message.role !== "assistant") return entry;
    const message = entry.message;
    let content;
    const blocks = [...cardBlocks(entry, sessionId)];
    // Keep JSON in reading order, then replace text from the end so offsets stay valid.
    const views = blocks.map(({ id, source, card }) => {
      const values = (!selected || selected.has(entry.id)) && Object.hasOwn(edits, id)
        ? restoredInputs(card, source, edits[id]) : undefined;
      const view = snapshot(card, values ?? cardValues(card));
      cards.push({ entryId: entry.id, id, ...view });
      return view;
    });
    for (let position = blocks.length - 1; position >= 0; position--) {
      const { index, from, to } = blocks[position];
      const view = views[position];
      content ??= message.content.slice();
      const current = content[index];
      if (current.type === "text") content[index] = { ...current,
        text: current.text.slice(0, from) + asText(view, chinese) + current.text.slice(to) };
    }
    return content ? { ...entry, message: { ...message, content } } : entry;
  });
  return { entries: projected, cards };
}

export interface ExportOptions { edits?: Edits; chinese?: boolean; leaf?: string; branch?: string }

export async function exportOptions(request: Request): Promise<ExportOptions> {
  if (request.method !== "POST") return {};
  const input = await parseJsonWithinLimit(request, 2 * 1024 * 1024);
  if (!input || typeof input !== "object") return {};
  return input as ExportOptions;
}

export function scopedEdits(entries: SessionEntry[], leaf: string | null, options: ExportOptions) {
  if (!options.edits || typeof options.edits !== "object" || options.branch !== historyBranchKey(entries, leaf)) return {};
  return options.edits;
}

// Pi embeds a base64 JSON tree. Change the display copy only, preserving the original branch tree.
export function exportHtmlSnapshots(html: string, id: string, options: ExportOptions) {
  return html.replace(/(<script id="session-data" type="application\/json">)([A-Za-z0-9+/=]+)(<\/script>)/, (all, start, encoded, end) => {
    const data = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    const entries: SessionEntry[] = data.entries;
    if (data.header?.id !== id || !Array.isArray(entries)) return all;
    const leaf = options.leaf ?? data.leafId;
    const selected = new Set(historyPath(entries, leaf).map(entry => entry.id));
    const out = exportCards(id, entries, scopedEdits(entries, leaf, options), options.chinese === true, selected);
    if (!out.cards.length) return all;
    const copy = JSON.stringify({ ...data, entries: out.entries });
    return start + Buffer.from(copy).toString("base64") + end;
  });
}
