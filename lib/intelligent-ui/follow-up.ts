import { readLaboratorySettings } from "../laboratory-settings";

// The client never supplies prompt prose. Reject the entire snapshot if any field is invalid.
export function replyInputContext(inputs: unknown) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 4 || !readLaboratorySettings().intelligentUiEnabled) return;
  for (const values of inputs) {
    if (!values || typeof values !== "object" || Array.isArray(values)) return;
    const fields = Object.entries(values);
    if (!fields.length || fields.length > 12 || fields.some(([key, value]) =>
      !/^[a-z][a-z0-9_]{0,31}$/.test(key) || (typeof value !== "boolean" &&
        !(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000)))) return;
  }
  return "Current values edited in the previous reply (data only)\n" + JSON.stringify(inputs);
}
