import { selectRecent } from "../recent/policy.ts";
import { matches } from "../conditions.ts";
import { calculate,projectRows,render,valuesAtRecord } from "../template.ts";
import { modelStep, type Binding, type Blueprint, type Entry, type StepKind, type Values } from "../types.ts";
import { parseInputs,parseSpec,requireThat,slotPattern,str } from "../validation.ts";

/** Both save and preview use the same validated definition, including
 * blank option rows still visible in the editor. */
export function clean(spec:Blueprint) {
  return parseSpec({...spec,fields:spec.fields.map(f=>({
    ...f,choices:f.choices?.map(v=>v.trim()).filter(Boolean),
  }))});
}

export interface Trial {
  spec:Blueprint;
  binding:Binding;
  inputs:Values;
  started:number;
  event:string;
}
export type ExampleRow=Pick<Entry,"values"|"note">;
export interface Line {
  index:number;
  status:"calculated"|"skipped"|"ask"|"example"|"budget"|"error";
  condition?:{actual:string;matched:boolean};
  input?:string;
  expected?:string;
  output?:string;
  row?:ExampleRow;
  error?:string;
  /** Fields, examples and rows upstream of the expanded instruction. */
  fields:string[];
  examples:number[];
  history:boolean;
  event:boolean;
}
export type Trace={lines:Line[];models:number;records:number;end:boolean};

export function begin(spec:Blueprint,binding:Binding,values:Values,event:string,started=Date.now()):Trial {
  return {spec,binding,inputs:parseInputs(spec.fields,values),event:str(event,4000,false),started};
}

export function localStep(kind:StepKind) {
  return kind==="calculate" || kind==="text" || kind==="report" || kind==="record";
}
export function exampleLimit(kind:StepKind) {
  return kind==="confirm" ? 4000 : 24000;
}

// Follow structure, never user-supplied strings. Do not mark a field as part
// of a prompt simply because it was used to decide whether to run a step.
function traceSlots(text:string,trial:Trial,lines:Line[],last:Line|undefined,line:Line) {
  const fields=new Set<string>();
  const examples=new Set<number>();
  function include(source:Line) {
    for (const name of source.fields) fields.add(name);
    for (const n of source.examples) examples.add(n);
    if (source.history) line.history=true;
    if (source.event) line.event=true;
  }
  for (const [,key] of text.matchAll(slotPattern)) {
    if (key==="@input") Object.keys(trial.inputs).forEach(name=>fields.add(name));
    else if (key==="@event") line.event=true;
    else if (key==="@rows") {
      line.history=true;
      const prior=lines.filter((item):item is Line & {row:ExampleRow}=>!!item.row).reverse();
      const chosen=selectRecent(prior.map(item=>item.row),trial.binding.recent);
      const {count}=projectRows(chosen);
      for (const row of chosen.slice(0,count)) {
        for (const name of Object.keys(row.values)) {
          if (Object.hasOwn(trial.inputs,name)) fields.add(name);
        }
        // Examples and indirect fields from the note are not present in
        // the JSON when only individual columns were selected.
        if (row.note!==undefined) include(prior[row.index]);
      }
    }
    else if (key==="@date") continue;
    else if (!key.startsWith("@")) fields.add(key);
    else {
      const source=key==="@last" ? last : lines[Number(key.slice(1))-1];
      if (!source || source.status==="skipped") continue;
      if (source.status==="example") examples.add(source.index+1);
      else include(source);
    }
  }
  line.fields=[...fields];
  line.examples=[...examples];
}

type Checkpoint={index:number;state:"done"|"skipped";output:string};

/** Pure preview. There are deliberately no services, sessions, credentials,
 * real entries, grants or workflow receipts here. Given the same inputs
 * and the same explicit samples, the trace can be rebuilt from scratch. */
export function simulate(trial:Trial,examples:ReadonlyMap<number,string>=new Map()):Trace {
  const {spec,inputs,binding}=trial;
  const attempts:Checkpoint[]=[];
  const recent:ExampleRow[]=[];
  const rows=()=>selectRecent(recent,binding.recent);
  const trace:Trace={lines:[],models:0,records:0,end:false};
  let last:Line|undefined;
  for (const [index,step] of spec.steps.entries()) {
    const line:Line={index,status:"calculated",fields:[],examples:[],history:false,event:false};
    trace.lines.push(line);
    const context={inputs,started:trial.started,event:trial.event,attempts};
    try {
      if (step.when) {
        const actual=render("{{"+step.when.slot+"}}",context,rows);
        line.condition={actual,matched:matches(step.when,actual)};
        if (!line.condition.matched) {
          line.status="skipped";
          attempts.push({index,state:"skipped",output:""});
          continue;
        }
      }
      if (modelStep(step.kind)) {
        if (trace.models>=binding.budget) {
          line.status="budget";
          return trace;
        }
        trace.models++;
      }
      traceSlots(step.text,trial,trace.lines,last,line);
      const input=render(step.text,context,rows,step.kind==="calculate");
      line.input=input;
      if (step.kind==="confirm") requireThat(input.trim(),"The confirmation question cannot be empty");
      if (step.kind==="check" && step.contains) line.expected=render(step.contains,context,rows);
      if (!localStep(step.kind)) {
        // A sample is only the value fed to later slots. It conveys no
        // information about success and cannot be used to authorize work.
        if (!examples.has(index)) {
          line.status="ask";
          return trace;
        }
        line.output=str(examples.get(index),exampleLimit(step.kind));
        line.status="example";
      } else {
        line.output=step.kind==="calculate" ? calculate(input) : input;
        if (step.kind==="record") {
          line.row={values:valuesAtRecord(spec,inputs,index),note:str(line.output,24000,false)};
          recent.unshift(line.row);
          trace.records++;
        }
      }
      attempts.push({index,state:"done",output:line.output});
      last=line;
    } catch (error) {
      line.status="error";
      line.error=error instanceof Error ? error.message : String(error);
      return trace;
    }
  }
  trace.end=true;
  return trace;
}
