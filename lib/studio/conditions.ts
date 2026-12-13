import type { Condition } from "./types.ts";

export function needsValue(op: Condition["op"]) { return op !== "empty" && op !== "present"; }
export function numericCondition(op: Condition["op"]) { return ["gt","gte","lt","lte"].includes(op); }
export function decimal(value: string) {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(Number(value));
}

/** Same deterministic comparisons in the form preview and the worker.
 * Equality compares trimmed text exactly. Blank values never pass numeric tests. */
export function matches(condition: Condition, input: string) {
  const left = input.trim(), right = condition.value?.trim() ?? "";
  if (needsValue(condition.op) && !right) return false;
  if (numericCondition(condition.op) && (!decimal(left) || !decimal(right))) return false;
  switch (condition.op) {
    case "empty": return !left;
    case "present": return !!left;
    case "eq": return left === right;
    case "neq": return left !== right;
    case "contains": return left.includes(right);
    case "excludes": return !left.includes(right);
    case "gt": return Number(left) > Number(right);
    case "gte": return Number(left) >= Number(right);
    case "lt": return Number(left) < Number(right);
    case "lte": return Number(left) <= Number(right);
  }
}
