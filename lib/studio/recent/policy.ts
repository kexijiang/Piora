import type { Blueprint, Entry, RecentScope } from "../types.ts";

export const slotPattern = /\{\{\s*([^{}]+?)\s*\}\}/gu;

export function readsRows(spec:Blueprint) {
  return spec.steps.some(step=>[step.text,step.contains].some(text=>{
    if (!text) return false;
    for (const match of text.matchAll(slotPattern)) if (match[1]==="@rows") return true;
    return false;
  }));
}

export function recordColumns(spec:Blueprint) {
  return [...spec.fields.map(field=>field.name),...spec.steps.flatMap(step=>step.column ? [step.column] : [])];
}

export type RecentRow=Pick<Entry,"values">&Partial<Pick<Entry,"note">>;

/** Use the same projection for execution, inspection and rehearsal. Only
 * look inside the newest N records, even if some predate every selected key.
 * Source indices link simulated rows to their producing step without exposing
 * record IDs or a different column in the JSON slot. */
export function selectRecent(rows:readonly Pick<Entry,"values"|"note">[],scope?:RecentScope) {
  if (!scope) return [];
  return rows.slice(0,scope.limit).flatMap((row,index)=>{
    const fields=scope.fields.filter(name=>Object.hasOwn(row.values,name));
    if (!fields.length && !scope.note) return [];
    const values=Object.fromEntries(fields.map(name=>[name,row.values[name]]));
    return [{index,values,...(scope.note ? {note:row.note} : {})}];
  });
}
