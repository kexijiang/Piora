import { asciiFold, excerptLength } from "./excerpts.ts";
import { unpack, type StudioDb } from "../database.ts";
import type { Passage, Source } from "../types.ts";
import { array, id, integer, str } from "../validation.ts";

const passageSize = excerptLength;
const overlap = 110;

/** FTS5's unicode tokenizer leaves a CJK sentence as one word. Index overlapping pairs and single glyphs. */
export function terms(value: string, index = false) {
  const words: string[] = [];
  // Split script runs before matching letters so "RFC规范" indexes both words.
  const parts = value.normalize("NFKC").toLowerCase()
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu, " $& ")
    .match(/[\p{Letter}\p{Number}]+/gu) ?? [];
  for (const part of parts) {
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part)) {
      const glyphs = Array.from(part);
      if (index || glyphs.length === 1) words.push(...glyphs);
      for (let i = 1; i < glyphs.length; i++) words.push(glyphs[i - 1] + glyphs[i]);
    } else {
      words.push(part.slice(0, 80));
    }
  }
  return words;
}

// Stored offsets and DOM ranges are UTF-16 code units. Only split at valid
// character boundaries, including the overlapping end of a passage.
export function boundary(text:string, offset:number) {
  return offset > 0 && /[\udc00-\udfff]/.test(text.charAt(offset)) &&
    /[\ud800-\udbff]/.test(text.charAt(offset-1)) ? offset-1 : offset;
}
export function* indexRanges(body:string) {
  for (let at=0; at<body.length; at+=passageSize-overlap) {
    const start = boundary(body,at);
    const end = boundary(body,Math.min(start+passageSize,body.length));
    yield { start, text:body.slice(start,end) };
    if (end===body.length) break;
  }
}

function asPassage(s:Source,offset:number,text:string): Passage {
  return { sourceId:s.id, title:s.title, digest:s.digest, offset, text };
}

function selection(allowed:string[]|undefined) {
  const ids=allowed ? [...new Set(array(allowed,32,id))] : undefined;
  const slots=ids?.map(()=>"?").join(",");
  return { ids, slots };
}

/** Explicit literal searches include punctuation, partial words, and terms
 * spanning two chunks. Only matching documents enter JS. Use the actual
 * string to locate each hit rather than SQLite's code-point based offsets. */
export function findLiteral(db:StudioDb,value:string,allowed?:string[],limit=8) {
  const query=str(value,600).trim();
  const { ids,slots }=selection(allowed);
  if (ids && !ids.length) return [];
  const where=slots ? "id IN ("+slots+") AND " : "";
  const expression=/[a-z]/i.test(query) ? "lower(body)" : "body";
  const rows=db.prepare("SELECT data,body FROM sources WHERE "+where+
    "instr("+expression+",?)>0 ORDER BY updated DESC,id LIMIT ?")
    .iterate(...ids ?? [],asciiFold(query),integer(limit,1,32));
  const found:Passage[]=[];
  // SQLite's built-in lower() is ASCII-only. Keep the same mapping here
  // (locale-specific folds can change the length of a string).
  const target=asciiFold(query);
  for (const row of rows) {
    const source=unpack<Source>(row), body=String(row.body);
    const text=asciiFold(body);
    const first=text.indexOf(target);
    if (first<0) continue;
    const pad=Math.floor((passageSize-query.length)/2);
    let at=first;
    while(at>=0 && found.length<limit) {
      const offset=boundary(body,Math.max(0,Math.min(at-pad,body.length-passageSize)));
      const end=boundary(body,Math.min(body.length,offset+passageSize));
      found.push(asPassage(source,offset,body.slice(offset,end)));
      if (end>=body.length) break;
      // A second occurrence may start in the excerpt but end outside it.
      at=text.indexOf(target,Math.max(at+query.length,end-query.length+1));
    }
    if (found.length>=limit) break;
  }
  return found;
}

/** Resolve source IDs against a narrow side index before asking FTS for
 * text. Fetching source, position or body inside the ranking sort would
 * read the entire token stream for every match. Check the grant again
 * against the FTS row, never relying on an auxiliary index for access. */
function* ranked(db:StudioDb, query:string, ids:string[]|undefined, slots:string|undefined, limit:number) {
  const candidates = db.prepare(
    "SELECT passages.rowid AS chunk FROM passages "+
    (slots ? "CROSS JOIN passage_owners o ON o.chunk=passages.rowid " : "")+
    "WHERE passages MATCH ?"+(slots ? " AND o.material IN ("+slots+")" : "")+
    " ORDER BY rank,passages.rowid LIMIT ?",
  ).all(query,...ids??[],limit);
  if (!candidates.length) return;
  const fetch = db.prepare(
    "SELECT source,position,passages.body AS excerpt,sources.data AS data FROM passages "+
    "JOIN sources ON sources.id=passages.source WHERE passages.rowid=?"+
    (slots ? " AND passages.source IN ("+slots+")" : ""),
  );
  for (const {chunk} of candidates) {
    const row=fetch.get(chunk,...ids??[]);
    if (row) yield row;
  }
}

function passage(db:StudioDb,row:Record<string,unknown>) {
  const s=unpack<Source>(row);
  let offset=Number(row.position);
  let text=String(row.excerpt);
  // Old indices may have a replacement character instead of half a
  // surrogate pair at the boundary. Do not change a saved citation.
  if (text.startsWith("\ufffd") || text.endsWith("\ufffd")) {
    const body=String(db.prepare("SELECT body FROM sources WHERE id=?").get(s.id)!.body);
    offset=boundary(body,offset);
    text=body.slice(offset,boundary(body,offset+passageSize));
  }
  return asPassage(s,offset,text);
}

/** A rare complete phrase must outrank any number of documents repeating
 * parts of it. If there are more all-term hits than can fit in our ranked
 * selection, check for whole phrases in the original documents. */
export function search(db: StudioDb, value: string, allowed?: string[], limit = 8): Passage[] {
  const query = str(value, 600).trim();
  const { ids, slots } = selection(allowed);
  if (ids && !ids.length) return [];
  const words = [...new Set(terms(query))].slice(0, 40);
  if (!words.length) return [];
  integer(limit,1,32);
  const quoted = words.map(word => '"' + word + '"');
  const exact:Passage[]=[];
  const primary:Passage[]=[];
  const extra:Passage[]=[];
  const seen=new Set<string>();
  const matches=new Set<string>();
  const materials=new Set<string>();
  const normalized=asciiFold(query);
  function add(hit:Passage, literalOnly=false) {
    const key=hit.sourceId+":"+hit.offset;
    if (seen.has(key)) return;
    seen.add(key);
    const at=asciiFold(hit.text).indexOf(normalized);
    if (at>=0) {
      // One occurrence may be visible through two overlapping index rows.
      const match=hit.sourceId+":"+(hit.offset+at);
      if (matches.has(match)) return;
      matches.add(match);
      exact.push(hit);
    } else if (literalOnly) return;
    else if (materials.has(hit.sourceId)) extra.push(hit);
    else primary.push(hit);
    materials.add(hit.sourceId);
  }

  const step=limit*3;
  // Resolve small clusters of near misses from the index itself. Read
  // only as many bodies as needed and retain at most 'step' loose hits.
  const ceiling=256;
  let scanned=0;
  for (const row of ranked(db,quoted.join(" AND "),ids,slots,ceiling)) {
    add(passage(db,row),++scanned>step);
    if (exact.length===limit) return exact;
  }
  if (scanned===ceiling) {
    for (const hit of findLiteral(db,query,ids,limit)) {
      add(hit);
      if (exact.length===limit) return exact;
    }
  }
  if (quoted.length>1 && scanned<step) {
    for (const row of ranked(db,quoted.join(" OR "),ids,slots,step)) add(passage(db,row));
  }
  return [...exact,...primary,...extra].slice(0,limit);
}
