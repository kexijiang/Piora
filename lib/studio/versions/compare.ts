import { readsRows } from "../recent/policy.ts";
import { matchingAgenda } from "../calendar.ts";
import { supportsInsight } from "../insight-options.ts";
import { relevantRoles } from "../roles.ts";
import type { Binding,Blueprint,Condition,Field,ModelChoice,Rule,Step,StudioApp } from "../types.ts";

export type Definition={spec:Blueprint;binding:Binding};
export type Part="about"|"field"|"step"|"connection"|"role";
export type Attribute=
  "title"|"description"|"icon"|"position"|"fieldKind"|"required"|"total"|"hint"|"initial"|"choices"|
  "whole"|"nonnegative"|
  "stepKind"|"text"|"checks"|"contains"|"column"|"when"|"role"|"identity"|"model"|"strategy"|
  "recentFields"|"recentLimit"|"recentNote"|"budget"|"project"|"sources"|"sourceSession"|"language";
export type Cell=string|boolean|number|Condition|string[];
type Cells=Partial<Record<Attribute,Cell>>;
export interface Difference {attribute:Attribute;from?:Cell;to?:Cell}
export interface Change {
  part:Part;
  name?:string;
  index?:number;
  operation:"add"|"remove"|"change";
  rows:Difference[];
}

function field(value:Field,index:number):Cells {
  return {position:index+1,fieldKind:value.kind,required:!!value.required,hint:value.hint,
    initial:value.initial,choices:value.choices,total:value.kind==="number" ? value.total!==false:undefined,
    whole:value.kind==="number" ? !!value.whole:undefined,
    nonnegative:value.kind==="number" ? !!value.nonnegative:undefined};
}
function step(value?:Step):Cells|undefined {
  if (!value) return;
  const {title,kind,text,checks,contains,column,when,role}=value;
  return {title,stepKind:kind,text,checks,contains,column,when,role};
}
function model(choice:ModelChoice):Cells {
  return {identity:choice.identity,model:choice.model,strategy:choice.strategy};
}
function connection(value:Binding,spec:Blueprint):Cells {
  const {budget,project,sources,sourceSession,language}=value;
  const recent=readsRows(spec) ? value.recent:undefined;
  return {...model(value),budget,project,sources,sourceSession,language,
    recentFields:recent?.fields,recentLimit:recent?.limit,recentNote:recent?.note};
}

function compareCells(from?:Cells,to?:Cells) {
  const keys=Object.keys({...from,...to}) as Attribute[];
  return keys.flatMap(attribute=>{
    const a=from?.[attribute],b=to?.[attribute];
    if (a===b || JSON.stringify(a)===JSON.stringify(b)) return [];
    return [{attribute,from:a,to:b}];
  });
}

/** Field names are the actual record keys. Steps use their position in
 * the pipeline (numbered slots bind to a position, not the step title).
 * Compare only the definition, never saved rows, task history or secrets. */
export function changes(before:Definition,after:Definition):Change[] {
  const result:Change[]=[];
  const add=(part:Part,from?:Cells,to?:Cells,extra?:{name?:string;index?:number})=>{
    const rows=compareCells(from,to);
    if (rows.length) result.push({part,rows,...extra,operation:from ? to ? "change":"remove":"add"});
  };
  const about=({title,icon,description}:Blueprint):Cells=>({title,icon,description});
  const a=before.spec,b=after.spec;
  add("about",about(a),about(b));
  function named<T extends {name:string}>(part:Part,left:T[],right:T[],describe:(item:T,index:number)=>Cells) {
    const fields=(list:T[])=>new Map(list.map((item,i)=>[item.name,describe(item,i)]));
    const from=fields(left),to=fields(right);
    for (const name of new Set([...from.keys(),...to.keys()])) add(part,from.get(name),to.get(name),{name});
  }
  named("field",a.fields,b.fields,field);
  for (let i=0;i<Math.max(a.steps.length,b.steps.length);i++) {
    add("step",step(a.steps[i]),step(b.steps[i]),{index:i});
  }
  const left=relevantRoles(a,before.binding),right=relevantRoles(b,after.binding);
  add("connection",connection(left,a),connection(right,b));
  named("role",left.roles ?? [],right.roles ?? [],model);
  return result;
}

export function pausedBySave(appId:string,rules:Rule[]) {
  return rules.filter(rule=>rule.enabled &&
    (rule.appId===appId || rule.trigger.kind==="completed" && rule.trigger.appId===appId));
}

function names(spec:Blueprint) {
  return [...spec.fields.map(f=>f.name),...spec.steps.flatMap(step=>step.column ? [step.column] : [])];
}
export function effects(app:StudioApp,next:Blueprint) {
  const columns=new Set(names(next));
  return {
    historical:names(app.spec).filter(name=>!columns.has(name)),
    agenda:!!app.agenda && !matchingAgenda(next,app.agenda),
    insight:!!app.insight && !supportsInsight(next,app.insight),
  };
}

export interface SuggestionBase extends Definition {prompt:string}
export function sameRequest(base:SuggestionBase,current:SuggestionBase) {
  return base.prompt===current.prompt &&
    (base.spec===current.spec || JSON.stringify(base.spec)===JSON.stringify(current.spec)) &&
    (base.binding===current.binding || JSON.stringify(base.binding)===JSON.stringify(current.binding));
}

const segments=typeof Intl.Segmenter==="function" ? new Intl.Segmenter(undefined,{granularity:"grapheme"}) : undefined;
function parts(value:string) {
  return segments ? Array.from(segments.segment(value),s=>s.segment) : Array.from(value);
}

/** A compact hint for longer changed strings. Split at grapheme boundaries when available so that
 * two different emoji sharing a surrogate cannot become broken previews. */
export function highlight(a:string,b:string) {
  const left=parts(a),right=parts(b);
  const size=Math.min(left.length,right.length);
  let start=0,end=0;
  while (start<size && left[start]===right[start]) start++;
  while (end+start<size && left.at(-1-end)===right.at(-1-end)) end++;
  const split=(text:string[])=>({
    before:text.slice(0,start).join(""),
    marked:text.slice(start,text.length-end).join(""),
    after:text.slice(text.length-end).join(""),
  });
  return [split(left),split(right)] as const;
}
