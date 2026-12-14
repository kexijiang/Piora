import type { Blueprint } from "../types.ts";
import { parseSpec, portable } from "../validation.ts";
import { readsRows } from "../recent/policy.ts";

export type Mode = "share" | "original";
export interface Options {
  mode: Mode;
  title: string;
  defaults: readonly string[];
}
export type Signal = "contact" | "path" | "link" | "key" | "direction";
export type Location = { area: "title" | "field" | "step"; index: number; signals: Signal[] };
export type Capability = "agent" | "checks" | "prompt" | "search" | "check" | "harmony" | "record" | "rows";

const controls = /[\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u206f\ufeff]/u;
const secretLabel = /(?:api[\s_-]?key|password|passwd|access[\s_-]?token|auth[\s_-]?token|secret|密码|密钥|口令|令牌|私钥)/i;
const patterns: [Signal, RegExp][] = [
  ["direction", controls],
  ["key", /(?:\bbearer\s+\S+|\bsk-[a-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[\s_-]?key|passwd|password|token|secret|密钥|密码|口令|令牌|私钥)["']?\s*[:=：]\s*\S)/i],
  ["path", /(?:\b[a-z]:[\\/]|\\\\[^\\\s]+\\|~\/|\/(?:Users|home|private|mnt)\/)/i],
  ["link", /\b(?:https?|file|ftp):\/\//i],
  ["contact", /(?:[^\s@]@[a-z0-9-]+\.[a-z]{2,}|(?:^|\D)1[3-9][0-9]{9}(?:\D|$))/i],
];

/** Surface locations, never excerpts. These are reading hints, not a
 * guarantee that a template is suitable for sharing. Only inspect the
 * already-normalized definition that is about to be exported or edited. */
export function inspectDefinition(spec: Blueprint) {
  const alerts: Location[] = [];
  function inspect(area: Location["area"], index: number, words: (string | undefined)[], sensitive = false) {
    const signals = patterns.filter(([kind, expression]) => (kind === "key" && sensitive)
      || words.some(word => word && expression.test(word))).map(([kind]) => kind);
    if (signals.length) alerts.push({ area, index, signals });
  }
  inspect("title", 0, [spec.title, spec.description]);
  spec.fields.forEach((field, index) => inspect("field", index,
    [field.name, field.hint, field.initial, ...(field.choices ?? [])],
    !!field.initial && secretLabel.test(field.name)));
  const effects = new Set<Capability>();
  spec.steps.forEach((step, index) => {
    inspect("step", index, [step.title, step.text, step.role, step.contains, step.when?.slot,
      step.when?.value, step.column, ...(step.checks ?? [])]);
    switch (step.kind) {
      case "agent": case "prompt": case "search": case "check": case "harmony": case "record":
        effects.add(step.kind);
    }
    if (step.checks?.length) effects.add("checks");
  });
  if (readsRows(spec)) effects.add("rows");
  return {
    effects: Array.from(effects),
    defaults: spec.fields.filter(f => !!f.initial).length,
    hints: spec.fields.filter(f => !!f.hint).length,
    alerts,
  };
}

/** Escape nonprinting direction changes in the actual file too. JSON.parse
 * restores the original characters without modifying commands or checks. */
export function visibleDefinition(spec: Blueprint) {
  return portable(spec).replace(new RegExp(controls.source, "gu"),
    value => "\\u" + value.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function prepareDefinition(input: Blueprint, options: Options) {
  const original = parseSpec(input);
  const spec = options.mode === "original" ? original : parseSpec({
    ...original, title: options.title, description: "",
    fields: original.fields.map(field => ({
      ...field, hint: undefined, initial: options.defaults.includes(field.name) ? field.initial : undefined,
    })),
  });
  return { spec, content: visibleDefinition(spec), review: inspectDefinition(spec) };
}
