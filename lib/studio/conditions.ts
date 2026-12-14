import type { Condition } from "./types.ts";
import { compareAmount, decimalValue } from "./decimal.ts";

export function needsValue(op: Condition["op"]) { return op !== "empty" && op !== "present"; }
export function numericCondition(op: Condition["op"]) { return ["gt","gte","lt","lte"].includes(op); }

function plainDecimal(value: string) {
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return decimalValue(value);
}
export function decimal(value: string) { return !!plainDecimal(value); }

/** Same deterministic comparisons in the form preview and the worker.
 * Equality compares trimmed text exactly. Blank values never pass numeric tests. */
export function matches(condition: Condition, input: string) {
  const left = input.trim(), right = condition.value?.trim() ?? "";
  if (needsValue(condition.op) && !right) return false;
  switch (condition.op) {
    case "empty": return !left;
    case "present": return !!left;
    case "eq": return left === right;
    case "neq": return left !== right;
    case "contains": return left.includes(right);
    case "excludes": return !left.includes(right);
    default: {
      const a = plainDecimal(left), b = plainDecimal(right);
      if (!a || !b) return false;
      const order = compareAmount(a, b);
      switch (condition.op) {
        case "gt": return order > 0;
        case "gte": return order >= 0;
        case "lt": return order < 0;
        case "lte": return order <= 0;
      }
    }
  }
}
