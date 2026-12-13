import { DEFAULT_FONT_PREFERENCE } from "../../lib/font-preferences";
import type { FlowCall, FlowStep } from "./turn-flow";

type Item =
  | { kind: "message"; step: FlowStep }
  | { kind: "tool"; node: FlowCall }
  | { kind: "live" };

export type FlowBox = Item & {
  id: string; x: number; y: number; width: number; height: number;
};
export interface FlowEdge { from: string; to: string; path: string }

const gap = 38;
const gutter = 26;

/** One assistant message fans out into its own calls, then rejoins at the
 * next response. Only connect adjacent rows, never infer tool dependencies. */
export function layoutFlow(steps: FlowStep[], live: boolean, uiSize = DEFAULT_FONT_PREFERENCE.size) {
  // Keep room for the label and status on one line. The first two lines
  // use --text-sm at 1.4 line height, tool cards have an extra output line.
  const extra = Math.max(0, uiSize - DEFAULT_FONT_PREFERENCE.size);
  const columnWidth = 238 + 6 * extra;
  const singleWidth = 296 + 6 * extra;
  const lineGrowth = Math.ceil(1.25 * extra);
  const messageHeight = 76 + 2 * lineGrowth;
  const toolHeight = 132 + 3 * lineGrowth;
  const columns = steps.reduce((max, step) => Math.max(max, step.batch.length), 1);
  const width = Math.max(singleWidth, columns * (columnWidth + gutter) - gutter) + 48;
  const boxes: FlowBox[] = [];
  const edges: FlowEdge[] = [];
  let top = 24;
  let previous: FlowBox[] = [];
  function row(items: (Item & { id: string })[], height: number) {
    const w = items.length === 1 ? singleWidth : columnWidth;
    const left = (width - (w + gutter) * items.length + gutter) / 2;
    const next = items.map((item, index) => ({
      ...item, x: left + (w + gutter) * index, y: top, width: w, height,
    }));
    for (const box of next) {
      for (const parent of previous) {
        const x = parent.x + parent.width / 2;
        const end = box.x + box.width / 2;
        const y = top - gap;
        const mid = top - gap / 2;
        edges.push({ from: parent.id, to: box.id, path: `M${x},${y} C${x},${mid + 7} ${end},${mid - 7} ${end},${top - 4}` });
      }
      boxes.push(box);
    }
    top += height + gap;
    previous = next;
  }

  for (const [index, step] of steps.entries()) {
    row([{ kind: "message", step, id: "message-" + index }], messageHeight);
    if (step.batch.length) row(step.batch.map(node => ({ kind: "tool", node, id: "call-" + node.call.toolCallId })), toolHeight);
  }
  if (live) row([{ kind: "live", id: "message-" + steps.length }], messageHeight);
  return { boxes, edges, width, height: top - gap + 24 };
}
