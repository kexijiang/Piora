import { appIcons, comparisons, fieldTypes, stepTypes, type Binding, type Blueprint, type Condition, type Field, type Step, type Values } from "./types.ts";
import { needsValue, numericCondition, decimal } from "./conditions.ts";
import { readsRows, recordColumns, slotPattern } from "./recent/policy.ts";
import { checkLimit, checkedCommand } from "./verification/checks.ts";

export class StudioError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "StudioError";
    this.status = status;
  }
}
export function requireThat(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new StudioError(message, status);
}
export function object(value: unknown): Record<string, unknown> {
  requireThat(!!value && typeof value === "object" && !Array.isArray(value), "Invalid object");
  return value as Record<string, unknown>;
}
export function str(value: unknown, max: number, required = true): string {
  if (!required && value == null) return "";
  requireThat(typeof value === "string" && value.length <= max && !value.includes("\0"), "Invalid text (max " + max + ")");
  requireThat(!required || value.trim(), "A value is required");
  return value;
}
export function id(value: unknown): string {
  const text = str(value, 128);
  requireThat(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(text), "Invalid identifier");
  return text;
}
export function integer(value: unknown, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  requireThat(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, "Invalid number");
  return value;
}
export function option<T extends string>(value: unknown, allowed: readonly T[]): T {
  requireThat(typeof value === "string" && allowed.includes(value as T), "Invalid choice");
  return value as T;
}
export function array<T>(value: unknown, max: number, parse: (v: unknown) => T): T[] {
  requireThat(Array.isArray(value) && value.length <= max, "Invalid list (max " + max + ")");
  return value.map(item => parse(item));
}
// Validate the original decimals without rounding through Number. An Excel
// count like 500.00 is whole, but even a very small nonzero fraction isn't.
export function numberIssue(field: Field, value: string) {
  if (!decimal(value)) return "invalid number";
  if (field.nonnegative && value.startsWith("-") && /[1-9]/.test(value)) return "must be zero or more";
  if (field.whole && /\.\d*[1-9]/.test(value)) return "must be an integer";
}

function fieldValue(field: Field, value: unknown, allowBlank: boolean) {
  const v = str(value, field.kind === "multiline" ? 12000 : 500, false);
  if (!v.trim()) {
    requireThat(allowBlank || !field.required, field.name + " · required");
    return "";
  }
  if (field.kind !== "multiline") requireThat(!/[\r\n]/.test(v), field.name + " · expected one line");
  if (field.kind === "number") {
    const issue = numberIssue(field, v);
    if (issue) throw new StudioError(field.name + " · " + issue);
  }
  if (field.kind === "choice") requireThat(field.choices?.includes(v), field.name + " · invalid option");
  if (field.kind === "date") {
    const date = new Date(v);
    requireThat(/^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(date.getTime()) && date.toISOString().startsWith(v), field.name + " · invalid date");
  }
  return v;
}
function parseField(raw: unknown): Field {
  const data = object(raw), name = str(data.name, 40).trim();
  requireThat(!/[{}\r\n]/.test(name) && !name.startsWith("@") && !(name in Object.prototype), "Invalid field name: " + name);
  const field: Field = { name, kind: option(data.kind, fieldTypes) };
  if (field.kind === "number" && data.total === false) field.total = false;
  for (const key of ["whole","nonnegative"] as const) {
    if (data[key] !== undefined) {
      requireThat(field.kind === "number" && typeof data[key] === "boolean", "Invalid numeric rule");
      if (data[key]) field[key] = true;
    }
  }
  if (data.required === true) field.required = true;
  if (data.hint) field.hint = str(data.hint, 250);
  if (field.kind === "choice") {
    field.choices = [...new Set(array(data.choices, 40, v => str(v, 120).trim()))];
    requireThat(field.choices.every(v => !/[\r\n]/.test(v)), "Enter one option per line");
    requireThat(field.choices.length, name + " · add options");
  }
  if (data.initial) field.initial = fieldValue(field, data.initial, true);
  return field;
}
export function parseInputs(fields: Field[], raw: unknown): Values {
  const data = object(raw);
  requireThat(Object.keys(data).every(k => fields.some(f => f.name === k)), "Unexpected input field");
  const values = Object.fromEntries(fields.map(f => [f.name, fieldValue(f, Object.hasOwn(data, f.name) ? data[f.name] : f.initial ?? "", false)]));
  requireThat(JSON.stringify(values).length < 48000, "Input is too large");
  return values;
}
export { slotPattern };
export const baseSlots = ["@input", "@date", "@event", "@rows"] as const;
function parseCondition(raw: unknown): Condition {
  const data = object(raw);
  const slot = str(data.slot,40).trim(), op = option(data.op,comparisons);
  if (!needsValue(op)) return {slot,op};
  const value = str(data.value,500).trim();
  requireThat(!numericCondition(op) || decimal(value), "Enter a numeric condition");
  return {slot,op,value};
}
export function parseSpec(value: unknown): Blueprint {
  const data = object(value);
  const fields = array(data.fields ?? [], 24, parseField);
  const names = new Set(fields.map(f => f.name));
  requireThat(names.size === fields.length, "Duplicate field name");
  for (const slot of baseSlots) names.add(slot);
  const steps = array(data.steps, 24, v => {
    const s = object(v), kind = option(s.kind, stepTypes);
    const step: Step = { kind, title: str(s.title, 100).trim(), text: str(s.text, 10000, !["record", "harmony"].includes(kind)) };
    if (kind === "check" && s.contains) step.contains = str(s.contains, 500);
    if (kind === "calculate" && s.column) step.column = parseField({ name: s.column, kind: "number" }).name;
    if (s.checks !== undefined) {
      requireThat(kind==="agent" && Array.isArray(s.checks) && s.checks.length>0 && s.checks.length<=checkLimit,"invalidChecks");
      requireThat(s.when===undefined,"conditionalChecks");
      const checks=Array.from(s.checks,value=>{
        const command=checkedCommand(value);
        requireThat(command,"invalidCheck");
        return command;
      });
      requireThat(new Set(checks).size===checks.length,"duplicateCheck");
      step.checks=checks;
    }
    if (s.when !== undefined) step.when = parseCondition(s.when);
    if ((kind === "prompt" || kind === "agent") && s.role) step.role = roleName(s.role);
    return step;
  });
  requireThat(steps.length > 0, "Add a step");
  const columns = new Set<string>();
  steps.forEach((s, index) => {
    if (s.when) {
      const {slot,op} = s.when;
      requireThat(!s.column, "Calculated columns must always run");
      requireThat(names.has(slot) && !["@rows","@input"].includes(slot), "Unknown condition target: " + slot);
      const field = fields.find(f => f.name === slot);
      if (field && numericCondition(op)) requireThat(field.kind === "number", "Choose a numeric field for comparison");
      if (field?.kind === "choice" && (op === "eq" || op === "neq")) {
        requireThat(field.choices?.includes(s.when.value!), "Condition choice no longer exists");
      }
    }
    if (s.column) {
      requireThat(!names.has(s.column) && !columns.has(s.column), "Duplicate field name");
      for (const match of s.text.matchAll(slotPattern)) {
        requireThat(fields.some(f => f.kind === "number" && f.name === match[1]), "Calculated columns can only reference numeric inputs");
      }
      columns.add(s.column);
    }
    for (const template of [s.text, s.contains ?? ""]) {
      for (const match of template.matchAll(slotPattern)) requireThat(names.has(match[1]), "Unknown field or step: " + match[1]);
    }
    names.add("@last");
    names.add("@" + (index + 1));
  });
  const spec: Blueprint = {
    title: str(data.title, 80).trim(), description: str(data.description, 500, false).trim(),
    icon: option(data.icon ?? "spark", appIcons), fields, steps,
  };
  requireThat(!/[\r\n]/.test(spec.title), "Use a single line for the app name");
  requireThat(JSON.stringify(spec).length <= 60000, "Application definition too large");
  return spec;
}
function roleName(value:unknown) {
  const name = str(value,40).trim();
  requireThat(!/[{}\r\n]/.test(name),"Choose a short role name");
  return name;
}
function modelChoice(b:Record<string,unknown>) {
  return {
    ...(b.identity ? { identity: id(b.identity) } : {}),
    ...(b.model ? { model: str(b.model, 400) } : {}),
    strategy:option(b.strategy ?? "default", ["default", "economy", "context"] as const),
  };
}
export function parseRecent(value:unknown,spec?:Blueprint) {
  if (value===undefined || (spec && !readsRows(spec))) return;
  const data=object(value);
  const fields=array(data.fields,48,key=>str(key,40));
  const note=data.note;
  requireThat(typeof note==="boolean" && (note || fields.length) && new Set(fields).size===fields.length,"recentScope");
  requireThat(fields.every(name=>!(name in Object.prototype) && !name.startsWith("@")),"recentScope");
  if (spec) {
    const allowed=new Set(recordColumns(spec));
    requireThat(fields.every(name=>allowed.has(name)),"recentScope");
  }
  return {fields,note,limit:integer(data.limit,1,20)};
}

export function parseBinding(value: unknown,spec?:Blueprint): Binding {
  const b = object(value ?? {});
  const recent=parseRecent(b.recent,spec);
  const roles = array(b.roles ?? [],24,raw=>{
    const role = object(raw);
    return {name:roleName(role.name),...modelChoice(role)};
  });
  requireThat(new Set(roles.map(role=>role.name)).size === roles.length,"Duplicate role assignment");
  return {
    ...(recent ? {recent} : {}),
    ...(b.project ? { project: str(b.project, 2048) } : {}),
    ...modelChoice(b),
    ...(roles.length ? {roles} : {}),
    ...(b.sourceSession ? { sourceSession: id(b.sourceSession) } : {}),
    sources: [...new Set(array(b.sources ?? [], 32, id))],
    budget: integer(b.budget ?? 5, 1, 50),
    language: option(b.language ?? "zh-CN", ["zh-CN", "en"] as const),
  };
}
function hasNumberRules(spec: Blueprint) {
  return spec.fields.some(field => field.whole || field.nonnegative);
}
export function parsePortable(raw: unknown): Blueprint {
  const data = object(raw);
  requireThat(data.format === "piora.app" && (data.version === 1 || data.version === 2 || data.version === 3 || data.version === 4), "Unsupported Piora app file");
  const spec=parseSpec(data.spec);
  requireThat((data.version === 4) === hasNumberRules(spec), "Unsupported Piora app file");
  requireThat(data.version!==3 || readsRows(spec),"Unsupported Piora app file");
  requireThat(data.version!==1 || !spec.steps.some(step=>step.checks),"Unsupported Piora app file");
  return spec;
}
export function portable(spec: Blueprint): string {
  // Older readers must not silently discard input restrictions or checks,
  // or read records where the current format requires a local opt-in.
  const safe=parseSpec(spec);
  const version=hasNumberRules(safe) ? 4 : readsRows(safe) ? 3 : safe.steps.some(step=>step.checks) ? 2 : 1;
  return JSON.stringify({ format: "piora.app", version, spec: safe }, null, 2);
}
export function stamp(value: unknown, expected: number): void {
  requireThat(value === expected, "Changed elsewhere. Refresh and try again.", 409);
}
