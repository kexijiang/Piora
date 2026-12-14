import type { Blueprint } from "./types.ts";

/** The trigger must check the observed record, even when a template also
 * offers manual selection. Static IDs and derived values could certify a
 * different run. Keep them usable for manual runs and unrelated triggers. */
export function scenarioInputs(spec: Blueprint): string[] | null {
  const names = new Set<string>();
  for (const step of spec.steps) {
    if (step.kind !== "harmony") continue;
    const text = step.text.trim();
    if (text === "{{@event}}") continue;
    const field = spec.fields.find(f => text === "{{" + f.name + "}}");
    if (!field || (field.kind !== "text" && field.kind !== "multiline")) return null;
    names.add(field.name);
  }
  return [...names];
}
