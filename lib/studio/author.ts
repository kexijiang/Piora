import type { Blueprint, Field, Step } from "./types.ts";
import { slotPattern } from "./validation.ts";

/** Keep numbered references bound to the same logical step across reorder/removal.
 * @last remains relative. Missing and forward references fail validation before save. */
function remap(steps: Step[], slot: (name: string) => string) {
  const update = (text: string) => text.replace(slotPattern, (raw, name) => {
    const next = slot(name);
    return name === next ? raw : "{{" + next + "}}";
  });
  return steps.map(step => ({
    ...step, text: update(step.text),
    ...(step.contains && { contains: update(step.contains) }),
    ...(step.when && { when:{ ...step.when, slot:slot(step.when.slot) } }),
  }));
}
export function moveItem<T>(items: T[], index: number, to?: number) {
  const copy = [...items];
  const [item] = copy.splice(index, 1);
  if (to !== undefined) copy.splice(to, 0, item);
  return copy;
}
export function moveStep(steps: Step[], index: number, to?: number) {
  const order = moveItem(steps.map((_,i) => i), index, to);
  return remap(order.map(i => steps[i]), slot => {
    if (!/^@[1-9]\d*$/.test(slot)) return slot;
    const target = order.indexOf(Number(slot.slice(1)) - 1);
    return target === -1 ? "@missing" : "@" + (target + 1);
  });
}
export function updateField(spec: Blueprint, index: number, patch: Partial<Field>) {
  const fields = spec.fields.map((field, i) => i === index ? { ...field, ...patch } : field);
  const prior = spec.fields[index].name.trim(), next = fields[index].name.trim();
  if (!prior || prior === next || !next || /[{}]/.test(next) || next.startsWith("@") ||
      fields.some((f,i) => i !== index && [prior,next].includes(f.name.trim()))) return { ...spec, fields };
  return { ...spec, fields, steps: remap(spec.steps, key => key === prior ? next : key) };
}
