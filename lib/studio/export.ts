import type { Entry } from "./types.ts";

/** Keep spreadsheet readers from interpreting a text cell as a formula. */
export function csvCell(value: string) {
  const dangerous = /^[\s\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u.test(value) && !/^[+-]?\d+(?:\.\d+)?$/.test(value);
  return '"' + (dangerous ? "'" : "") + value.replaceAll('"', '""') + '"';
}
export function entryCSV(entries: Entry[], columns: string[], meta: { created: string; note: string; updated: string }) {
  const keys = [...new Set([...columns,...entries.flatMap(row => Object.keys(row.values))])];
  const row = (items: string[]) => items.map(csvCell).join(",");
  return "\uFEFF" + [row([meta.created,...keys,meta.note,meta.updated]), ...entries.map(entry => row([
    new Date(entry.created).toISOString(), ...keys.map(k => entry.values[k] ?? ""), entry.note, new Date(entry.updated).toISOString(),
  ]))].join("\r\n");
}
