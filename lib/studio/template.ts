import type { Attempt, Blueprint, Run, Values } from "./types.ts";
import type { RecentRow } from "./recent/policy.ts";
import { requireThat, slotPattern } from "./validation.ts";
import { calculate } from "./arithmetic.ts";
export { calculate };

export function localDate(at: number) {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

type TemplateState=Pick<Run, "inputs" | "started" | "event"> & {
  attempts: ReadonlyArray<Pick<Attempt, "state" | "index" | "output">>;
};

/** Both a live run and a preview keep the newest rows that fit. A single
 * larger row can still use the full slot allowance. Serialize each row once
 * and expose the exact included count to trace indirect field references. */
export function projectRows(rows: readonly RecentRow[]) {
  const encoded:string[]=[];
  let size=2;
  for (const row of rows) {
    const item=JSON.stringify({...row.values,"@note":row.note});
    const next=size+item.length+(encoded.length ? 1 : 0);
    if (encoded.length && next>16000) break;
    requireThat(next<=24000, "Row data is too long");
    encoded.push(item);
    size=next;
  }
  return {count:encoded.length,text:"["+encoded.join(",")+"]"};
}

/** Single-pass substitution. The contents of a field or a retrieved document never become a second template. */
export function render(template: string, run: TemplateState, rows: () => readonly RecentRow[], numeric = false,
  onSlot?: (key: string, offset: number) => void): string {
  const slots = new Map(Object.entries(run.inputs));
  slots.set("@date", localDate(run.started));
  slots.set("@event", run.event ?? "");
  slots.set("@input", Object.entries(run.inputs).map(([name, value]) => name + " · " + value).join("\n"));
  for (const attempt of run.attempts) {
    if (attempt.state === "done") {
      slots.set("@" + (attempt.index + 1), attempt.output);
      slots.set("@last", attempt.output);
    } else if (attempt.state === "skipped") {
      slots.set("@" + (attempt.index + 1), "");
      if (!slots.has("@last")) slots.set("@last", "");
    }
  }
  let size = template.length;
  const output = template.replace(slotPattern, (raw, key: string, index: number) => {
    if (key === "@rows" && !slots.has(key)) {
      slots.set(key, projectRows(rows()).text);
    }
    const v = slots.get(key);
    requireThat(v !== undefined, "Unknown field: " + key);
    requireThat(!numeric || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v), "Expected a number: " + key);
    if (!numeric) onSlot?.(key, index + size - template.length);
    size += v.length - raw.length + (numeric ? 2 : 0);
    requireThat(size <= 24000, "Step text exceeds 24,000 characters");
    return numeric ? "(" + v + ")" : v;
  });
  return output;
}

/** Re-evaluate only arithmetic over explicit numeric form fields. An edit never replays actions. */
export function calculatedValues(spec: Blueprint, values: Values, before = spec.steps.length): Values {
  const result: Values = {};
  for (const step of spec.steps.slice(0,before)) {
    if (step.kind !== "calculate" || !step.column) continue;
    result[step.column] = calculate(render(step.text, { inputs:values, started:0, attempts:[] }, () => [], true));
  }
  return result;
}

/** The record step uses only named calculations that precede it. */
export function valuesAtRecord(spec:Blueprint,inputs:Values,index:number):Values {
  return { ...inputs, ...calculatedValues(spec,inputs,index) };
}
