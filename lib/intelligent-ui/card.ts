const MAX_SPEC_LENGTH = 12_000;
const MAX_NUMBER = 1_000_000_000;

export type CardValue = number | boolean;
export type CardValues = Record<string, CardValue>;

type NumericField = { kind: "number" | "range"; initial: number; min: number; max: number; step: number };
type ChoiceField = { kind: "choice"; initial: number; options: Array<{ value: number; label: string }> };
type ToggleField = { kind: "toggle"; initial: boolean };
export type CardField = { id: string; label: string } & (NumericField | ChoiceField | ToggleField);

interface CardRow {
  label: string;
  operation: "sum" | "product" | "difference" | "divide";
  args: Array<string | number>;
  unit?: string;
}

export interface ReplyCard {
  version: 1;
  title: string;
  summary: string;
  display: "table" | "chart";
  fields: CardField[];
  rows: CardRow[];
}

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key)));
}

function text(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim()) && !/[\x00-\x1f\x7f]/.test(value);
}

function numeric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_NUMBER;
}

function boundedList(value: unknown, max: number): value is unknown[] {
  return Array.isArray(value) && value.length > 0 && value.length <= max;
}

export function acceptsValue(field: CardField, value: unknown): value is CardValue {
  if (field.kind === "toggle") return typeof value === "boolean";
  if (!numeric(value)) return false;
  if (field.kind === "choice") return field.options.some(option => option.value === value);
  if (value < field.min || value > field.max) return false;
  const steps = (value - field.min) / field.step;
  return Math.abs(steps - Math.round(steps)) < 0.000001;
}

function readField(raw: unknown): CardField | null {
  if (!record(raw, ["id", "label", "kind", "initial", "min", "max", "step", "options"])
    || typeof raw.id !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(raw.id) || !text(raw.label, 100)) return null;
  const base = { id: raw.id, label: raw.label };
  if (raw.kind === "toggle" && typeof raw.initial === "boolean") return { ...base, kind: raw.kind, initial: raw.initial };
  if (!numeric(raw.initial)) return null;
  if (raw.kind === "choice" && boundedList(raw.options, 12)) {
    const options = [];
    for (const option of raw.options) {
      if (!record(option, ["label", "value"]) || !text(option.label, 100) || !numeric(option.value)) return null;
      options.push({ label: option.label, value: option.value });
    }
    if (new Set(options.map(option => option.value)).size !== options.length) return null;
    const field = { ...base, kind: raw.kind, initial: raw.initial, options } as const;
    return acceptsValue(field, field.initial) ? field : null;
  }
  if ((raw.kind !== "number" && raw.kind !== "range") || !numeric(raw.min) || !numeric(raw.max)
    || !numeric(raw.step) || raw.step < 0.000001 || raw.max <= raw.min || (raw.max - raw.min) / raw.step > MAX_NUMBER) return null;
  const field: CardField = { ...base, kind: raw.kind, initial: raw.initial, min: raw.min, max: raw.max, step: raw.step };
  return acceptsValue(field, field.initial) ? field : null;
}

function readRow(raw: unknown, fieldIds: ReadonlySet<string>): CardRow | null {
  if (!record(raw, ["label", "operation", "args", "unit"]) || !text(raw.label, 120) || !boundedList(raw.args, 8)) return null;
  if (raw.unit !== undefined && !text(raw.unit, 25)) return null;
  const operation = raw.operation;
  if (operation !== "sum" && operation !== "product" && operation !== "difference" && operation !== "divide") return null;
  if ((operation === "difference" || operation === "divide") && raw.args.length !== 2) return null;
  const args = raw.args;
  if (!args.every((arg): arg is string | number => numeric(arg) || typeof arg === "string" && fieldIds.has(arg))) return null;
  return { label: raw.label, operation, args, ...(raw.unit === undefined ? {} : { unit: raw.unit }) };
}

/** A reply card can name local calculations only. Strings are text, including inside titles and labels. */
export function parseReplyCard(source: string): ReplyCard | null {
  if (!source.length || source.length > MAX_SPEC_LENGTH) return null;
  let raw: unknown;
  try { raw = JSON.parse(source); } catch { return null; }
  if (!record(raw, ["version", "title", "summary", "display", "fields", "rows"])
    || raw.version !== 1 || !text(raw.title, 120) || !text(raw.summary, 500)
    || (raw.display !== "table" && raw.display !== "chart")
    || !boundedList(raw.fields, 12) || !boundedList(raw.rows, 24)) return null;

  const fields: CardField[] = [];
  const fieldIds = new Set<string>();
  for (const input of raw.fields) {
    const field = readField(input);
    if (!field || fieldIds.has(field.id)) return null;
    fieldIds.add(field.id);
    fields.push(field);
  }
  const rows: CardRow[] = [];
  for (const input of raw.rows) {
    const row = readRow(input, fieldIds);
    if (!row) return null;
    rows.push(row);
  }
  return { version: 1, title: raw.title, summary: raw.summary, display: raw.display, fields, rows };
}

export function cardValues(card: ReplyCard, saved?: unknown): CardValues {
  const values = saved && typeof saved === "object" ? saved as Record<string, unknown> : {};
  return Object.fromEntries(card.fields.map(field => {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    return [field.id, acceptsValue(field, value) ? value : field.initial];
  }));
}

export function cardResults(card: ReplyCard, values: CardValues) {
  return card.rows.map(({ label, unit, operation, args }) => {
    const numbers = args.map(arg => typeof arg === "number" ? arg : Number(values[arg]));
    const [first, second] = numbers;
    let result: number;
    switch (operation) {
      case "sum": result = numbers.reduce((total, value) => total + value, 0); break;
      case "product": result = numbers.reduce((total, value) => total * value, 1); break;
      case "difference": result = first - second; break;
      case "divide": result = first / second; break;
    }
    return { label, unit, value: numeric(result) ? result : null };
  });
}
