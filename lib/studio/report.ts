import type { PhrasingContent, RootContent } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Citations } from "./types.ts";

export interface RunText {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  mono?: boolean;
  reference?: number;
}
export type Paragraph = {
  type: "paragraph" | "heading" | "quote" | "code" | "rule";
  spans: RunText[];
  level?: number;
  indent?: number;
  marker?: string;
};
export type ReportBlock = Paragraph | { type:"table"; rows: RunText[][][] };
export type RenderedReport = {
  formatted: boolean;
  blocks: ReportBlock[];
  detached: number[];
};

const parser = unified().use(remarkParse).use(remarkGfm).freeze();
const maybeRich = /(?:^|\n) {0,3}(?:#{1,6} |[>*+-] |\d+[.)] |~~~|---|___|[$\x60]{3})|[*_~\x60]{1,2}\S[^\n]*?[*_~\x60]|\|[^\n]*\||\]\(/u;

/** A shared, non-interactive layout for reading and OOXML export. Never load
 * embedded images, open links, render HTML, or execute diagrams. The original
 * response stays available verbatim. Only verified character offsets get links. */
export function layoutReport(text: string, citations?: Citations): RenderedReport {
  const blocks: ReportBlock[] = [];
  const numbers = new Set<number>();
  const used = new Set<number>();
  const refs = new Map<number,number>();
  for (const span of citations?.spans ?? []) {
    if (!text.startsWith("[" + span.number + "]",span.at)) continue;
    refs.set(span.at,span.number);
    numbers.add(span.number);
  }
  function literal(value: string, at: number | undefined, style: Omit<RunText,"text"> = {}): RunText[] {
    if (at === undefined || !refs.size || !text.startsWith(value,at)) return [{text:value,...style}];
    const result: RunText[] = [];
    let start = 0;
    for (const match of value.matchAll(/\[(\d+)\]/gu)) {
      const reference = refs.get(at + match.index);
      if (!reference || match[0] !== "["+reference+"]") continue;
      if (start !== match.index) result.push({text:value.slice(start,match.index),...style});
      result.push({text:match[0],...style,reference});
      used.add(reference);
      start = match.index + match[0].length;
    }
    if (start < value.length) result.push({text:value.slice(start),...style});
    return result;
  }
  function plain(): RenderedReport {
    return {formatted:false,blocks:[{type:"paragraph",spans:literal(text,0)}],detached:[]};
  }
  if (text.length > 24_000 || (!maybeRich.test(text) && !/\|[^\r\n]*\r?\n[ \t]*:?-+/u.test(text))) return plain();
  function source(node: RootContent) {
    const p = node.position;
    if (p?.start.offset === undefined || p.end.offset === undefined) throw new Error("No source span");
    return text.slice(p.start.offset,p.end.offset);
  }
  let remaining = 6000;
  function count(depth: number) {
    if (--remaining < 0 || depth > 24) throw new Error("Use the original layout");
  }
  function inline(nodes: PhrasingContent[], style: Omit<RunText,"text"> = {}, depth = 0): RunText[] {
    return nodes.flatMap((node): RunText[] => {
      count(depth);
      switch (node.type) {
        case "text": return literal(node.value,node.position?.start.offset,style);
        case "break": return [{ text:"\n", ...style }];
        case "strong": return inline(node.children,{...style,bold:true},depth+1);
        case "emphasis": return inline(node.children,{...style,italic:true},depth+1);
        case "delete": return inline(node.children,{...style,strike:true},depth+1);
        case "inlineCode": return [{ text:node.value,...style,mono:true }];
        case "link": {
          const name = inline(node.children,style,depth+1);
          if (node.url && node.url !== name.map(s=>s.text).join("")) name.push({ text:" ("+node.url+")",...style });
          return name;
        }
        default: return [{ text:source(node),...style }];
      }
    });
  }
  const add = (nodes: RootContent[], depth=0, marker?: string, quote=false) => {
    for (const node of nodes) {
      count(depth);
      switch (node.type) {
        case "list":
          node.children.forEach((item,i) => {
            const bullet = item.checked === true ? "☑" : item.checked === false ? "☐" :
              node.ordered ? (node.start ?? 1)+i+"." : "•";
            add(item.children,depth+1,bullet,quote);
          });
          break;
        case "blockquote":
          add(node.children,depth+1,marker,true);
          break;
        case "table": {
          const width = Math.max(...node.children.map(row=>row.children.length));
          if (width > 48 || width*node.children.length > 3000) throw new Error("Wide table");
          const rows = node.children.map(row => row.children.map(cell => inline(cell.children)));
          blocks.push({ type:"table",rows });
          break;
        }
        case "heading":
          blocks.push({ type:"heading",level:node.depth,spans:inline(node.children),indent:depth,marker });
          break;
        case "paragraph":
          blocks.push({ type:quote ? "quote" : "paragraph",spans:inline(node.children),indent:depth,marker });
          break;
        case "code":
          blocks.push({ type:"code",spans:[{text:node.value,mono:true}],indent:depth,marker });
          break;
        case "thematicBreak":
          blocks.push({type:"rule",spans:[]});
          break;
        default:
          blocks.push({type:"paragraph",spans:[{text:source(node)}],indent:depth,marker});
      }
      marker = undefined;
    }
  };
  try {
    add(parser.parse(text).children);
    const formatted = blocks.some(b=>b.type !== "paragraph" || b.marker || b.spans.some(s => s.bold || s.italic || s.mono || s.strike));
    return formatted ? {formatted:true,blocks,detached:[...numbers].filter(n => !used.has(n))} : plain();
  } catch { return plain(); }
}
