import type { Attempt, Blueprint, Run, Values } from "./types.ts";
import type { RecentRow } from "./recent/policy.ts";
import { requireThat, slotPattern, StudioError } from "./validation.ts";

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

/** A deliberately small arithmetic grammar. Never evaluate generated JavaScript. */
export function calculate(input: string): string {
  requireThat(input.length <= 1000, "Calculation is too long");
  const tokens = input.match(/\d+(?:\.\d*)?|\.\d+|[^\s]/gu) ?? [];
  let pos = 0;
  function expression(depth: number, level = 0): number {
    if (depth > 32) throw new StudioError("Calculation is too deeply nested");
    const token = tokens[pos++];
    let result: number;
    if (token === "(") {
      result = expression(depth + 1);
      requireThat(tokens[pos++] === ")", "Missing closing parenthesis");
    } else if (token === "+" || token === "-") {
      result = (token === "-" ? -1 : 1) * expression(depth + 1, 3);
    } else {
      result = Number(token);
      requireThat(Number.isFinite(result), "Expected a number");
    }
    while (pos < tokens.length) {
      const op = tokens[pos];
      const rank = op === "+" || op === "-" ? 1 : op === "*" || op === "/" ? 2 : 0;
      if (rank <= level) break;
      pos++;
      const right = expression(depth + 1, rank);
      result = op === "+" ? result + right : op === "-" ? result - right : op === "*" ? result * right : result / right;
      requireThat(Number.isFinite(result), "Invalid calculation or division by zero");
    }
    return result;
  }
  const value = expression(0);
  requireThat(pos === tokens.length, "Use numbers, parentheses and + - * / only");
  return String(Number(value.toPrecision(14)));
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
