/** No network, model, draft storage or attachment access. Keep the offsets
 * of the visible draft intact. Never silently fall back from a selection. */
export function draftExcerpt(value:string, start:number, end:number) {
  if (start<0 || end<start || end>value.length || !Number.isInteger(start) || !Number.isInteger(end))
    return {text:"",selected:true};
  if (start===end) return {text:value, selected:false};
  return {text:value.slice(start,end),selected:true};
}
