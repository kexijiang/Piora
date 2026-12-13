import type { Passage } from "../types.ts";

/** SQLite lower() folds ASCII letters. Keep all UTF-16 offsets stable. */
export function asciiFold(value:string) { return value.replace(/[A-Z]/g,c=>c.toLowerCase()); }

export const excerptLimit = 7;
export const excerptLength = 850;
export type ExcerptLocation = Omit<Passage,"text"> & { length:number };

export function location(item:Passage): ExcerptLocation {
  return {sourceId:item.sourceId,title:item.title,digest:item.digest,offset:item.offset,length:item.text.length};
}
export function excerptKey(hit: Passage) {
  return [hit.sourceId,hit.digest,hit.offset,hit.text.length].join(":");
}
export function overlaps(a:ExcerptLocation,b:ExcerptLocation) {
  return a.sourceId===b.sourceId && a.offset<b.offset+b.length && b.offset<a.offset+a.length;
}

/** Keep unsupported bracketed numbers as plain text even when e.g. Number("01") is 1. */
export function answerLinks(answer:string,count:number) {
  const links:{ at:number; label:string; index:number }[]=[];
  const unresolved=new Set<string>();
  const cited=new Set<number>();
  let clipped=false;
  for (const match of answer.matchAll(/\[([0-9]+)\]/g)) {
    const index=Number(match[1])-1;
    if (!/^[1-9]\d?$/.test(match[1]) || index>=count) {
      if (unresolved.size<12) unresolved.add(match[0].length>12?"[…]":match[0]);
      else clipped=true;
      continue;
    }
    if (links.length>=160) {clipped=true;continue;}
    cited.add(index);
    links.push({at:match.index,label:match[0],index});
  }
  return {links,unresolved:[...unresolved],count:cited.size,clipped};
}

export function excerptText(hits:Passage[]) {
  return hits.map((hit,i)=>"["+(i+1)+"] "+hit.title.replace(/\s+/g," ")+"\n"+hit.text).join("\n\n");
}

/** Textarea selection offsets are UTF-16 too, but the DOM normalizes
 * CRLF. Keep the map back to the stored text for older documents. */
export function selectedRange(item:Passage, start:number, end:number):Passage|undefined {
  if (start<0 || end<=start || end>item.text.length) return;
  const text=item.text;
  function index(pos:number) {
    if (!text.includes("\r\n")) return pos;
    let raw=0;
    for (let at=0;at<pos;at++) raw+=text[raw]==="\r" && text[raw+1]==="\n" ? 2 : 1;
    return raw;
  }
  const from=index(start),to=index(end);
  const part=text.slice(from,to);
  if (to>text.length || !part.trim() || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part)) return;
  return { ...item, offset:item.offset+from, text:part };
}

export function collision(hits:Passage[], next:Passage) {
  const conflict=hits.find(hit=>overlaps(location(hit), location(next)));
  if (conflict) return excerptKey(conflict)===excerptKey(next) && conflict.title===next.title ? "selected" : "overlap";
  if (hits.length>=excerptLimit) return "full";
}
