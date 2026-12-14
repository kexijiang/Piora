import type { Field, StudioApp, Values } from "./types.ts";
import { parseInputs } from "./validation.ts";

export interface InputGuess {
  name:string;
  line:number;
  value:string;
  problem?:"duplicate"|"invalid"|"ambiguous";
}
interface Line { number:number; text:string }
export interface ReadDraft {
  lines:Line[];
  oversized:boolean;
}

/** Match only a complete name followed by a delimiter. Never interpret an
 * arbitrary phrase such as "I think the total might be 23" as a number. */
export function readDraft(text:string):ReadDraft {
  if (text.length>48_000) return {lines:[],oversized:true};
  const lines:Line[]=[];
  for (const [i,row] of text.split(/\r\n|\r|\n/).entries()) {
    if (!row.trim()) continue;
    if (lines.length>=240) return {lines:[],oversized:true};
    lines.push({number:i+1,text:row.trim()});
  }
  return {lines,oversized:false};
}

export function accepts(field: Field, value: string) {
  if (!value.trim()) return false;
  try {
    parseInputs([field],{[field.name]:value});
    return true;
  } catch { return false; }
}

export function matchInputs(fields: Field[], draft: ReadDraft) {
  const found=new Map<string,InputGuess>();
  const unused:number[]=[];
  for (const {number,text} of draft.lines) {
    const matches:InputGuess[]=[];
    for (const {name} of fields) {
      if (!text.startsWith(name)) continue;
      const delimiter=/^ *[:：=\t]/.exec(text.slice(name.length));
      if (!delimiter) continue;
      matches.push({name,line:number,value:text.slice(name.length+delimiter[0].length).trim()});
    }
    if (!matches.length) unused.push(number);
    for (const guess of matches) {
      const current=found.get(guess.name);
      if (current) current.problem="duplicate";
      else found.set(guess.name,matches.length===1 ? guess : {...guess,problem:"ambiguous"});
    }
  }
  const rows=fields.flatMap(field=>{
    const guess=found.get(field.name);
    if (!guess) return [];
    if (!guess.problem && !accepts(field,guess.value)) guess.problem="invalid";
    return [guess];
  });
  return { rows, unused, count:rows.filter(r=>!r.problem).length };
}

export function prefillValues(rows:InputGuess[], omissions:readonly string[]):Values {
  return Object.fromEntries(rows.filter(r=>!r.problem && !omissions.includes(r.name)).map(r=>[r.name,r.value]));
}

export function firstDestination(apps:StudioApp[], text:string, source:string) {
  const draft=readDraft(text);
  // Prefer exact matches, then a compatible free text input. Preserve the
  // order of equally suitable destinations and keep archived apps hidden.
  let best:StudioApp | undefined;
  let score=-1;
  for (const app of apps) {
    const { fields,title }=app.spec;
    if (app.archived || !fields.length) continue;
    const {count,rows}=matchInputs(fields,draft);
    const points=count*8 + (rows.length ? 4 : text.length<=12_000 && fields.some(f=>accepts(f,text)) ? 2 : 0)
      + Number(title!==source);
    if (points>score) {
      best=app;
      score=points;
    }
  }
  return best?.id ?? "";
}
