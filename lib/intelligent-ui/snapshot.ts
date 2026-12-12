import { cardResults, cardValues, parseReplyCard, validInputs, type CardValues, type ReplyCard } from "./card";
import type { SessionEntry } from "../types";

export const storagePrefix = "piora:reply-card:v1:";
export function cardKey(id: string, branch: string) {
  return storagePrefix + id + (branch ? "@" + encodeURIComponent(branch) : "");
}

export interface SavedCard { source: string; values: CardValues }
export function snapshot(card: ReplyCard, values: CardValues) {
  return {
    version: card.version, title: card.title, summary: card.summary,
    inputs: card.fields.map(field => {
      const value = values[field.id];
      const choice = field.kind === "choice" ? field.options.find(option => option.value === value)?.label : undefined;
      return { id: field.id, label: field.label, value, ...(choice ? { choice } : {}) };
    }),
    results: cardResults(card, values),
  };
}

export function* cardBlocks(entry: SessionEntry, sessionId: string) {
  if (entry.type !== "message" || entry.message.role !== "assistant") return;
  for (const [index, block] of entry.message.content.entries()) {
    if (block.type !== "text" || !block.text.includes("piora-ui")) continue;
    // Match complete top-level fenced blocks only, skipping examples inside other fences.
    const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n/gm;
    let open;
    while ((open = fences.exec(block.text))) {
      const finish = new RegExp("^ {0,3}" + open[1][0] + "{" + open[1].length + ",}[ \\t]*\\r?$", "gm");
      finish.lastIndex = fences.lastIndex;
      const close = finish.exec(block.text);
      if (!close) break;
      const start = fences.lastIndex;
      fences.lastIndex = finish.lastIndex;
      if (open[2].trim() !== "piora-ui" || close.index - start > 12_004) continue;
      const source = block.text.slice(start, close.index).trim();
      const card = parseReplyCard(source);
      if (!card) continue;
      const offset = open.index + open[0].indexOf(open[1]);
      yield { id: [sessionId, entry.message.timestamp, index, offset].join(":"), index, from: open.index,
        to: finish.lastIndex, source, card };
    }
  }
}

export function restoredInputs(card: ReplyCard, source: string, saved: unknown) {
  if (!saved || typeof saved !== "object" || !("source" in saved) || !("values" in saved)) return;
  if (saved.source === source && validInputs(card, saved.values)) return cardValues(card, saved.values);
}
