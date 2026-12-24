export const TABLE_ROWS = 200;
export const TABLE_COLUMNS = 50;
const CELL_CHARS = 4096;
const TABLE_CHARS = 240_000;

export interface TablePreview {
  // Empty coordinates are "", null denotes a formula without a cached result.
  rows: (string | null)[][];
  columns: number;
  truncated: boolean;
  formulas: string[];
}

export interface WorkbookPreview extends TablePreview {
  sheets: string[];
  sheet: number;
}

export function columnName(index: number): string {
  let result = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(65 + (n - 1) % 26) + result;
  }
  return result;
}

/** Bound both the grid and repeated references to long shared strings. */
export class PreviewGrid {
  readonly table: TablePreview = { rows: [], columns: 0, truncated: false, formulas: [] };
  private remaining = TABLE_CHARS;

  add(row: number, column: number, value: string | null, formula = false) {
    const table = this.table;
    if (row >= TABLE_ROWS || column >= TABLE_COLUMNS) {
      table.truncated = true;
      return;
    }
    while (table.rows.length <= row) table.rows.push([]);
    const cells = table.rows[row];
    while (cells.length <= column) cells.push("");
    table.columns = Math.max(table.columns, column + 1);
    if (formula) table.formulas.push(columnName(column) + (row + 1));
    if (value !== null) {
      const limit = Math.min(this.remaining, CELL_CHARS);
      if (value.length > limit) {
        value = value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + "…";
        table.truncated = true;
      }
      this.remaining = Math.max(0, this.remaining - value.length);
    }
    cells[column] = value;
  }
}

/** Preview the existing, bounded UTF-8 editor snapshot. Never interpret formulas or HTML. */
export function parseDelimited(content: string, format: "csv" | "tsv"): TablePreview | null {
  const grid = new PreviewGrid();
  const delimiter = format === "csv" ? "," : "\t";
  let row = 0, column = 0;
  let i = content.startsWith("\uFEFF") ? 1 : 0;
  while (i < content.length) {
    if (row >= TABLE_ROWS) {
      grid.table.truncated = true;
      break;
    }
    let value = "";
    if (content[i] === '"') {
      const start = ++i;
      for (;;) {
        const end = content.indexOf('"', i);
        if (end < 0) return null;
        i = end + 1;
        if (content[i] !== '"') break;
        i++;
      }
      value = content.slice(start, i - 1).replaceAll('""', '"');
      if (i < content.length && ![delimiter, "\r", "\n"].includes(content[i])) return null;
    } else {
      const start = i;
      while (i < content.length && content[i] !== delimiter && content[i] !== "\r" && content[i] !== "\n") {
        if (content[i] === '"') return null;
        i++;
      }
      value = content.slice(start, i);
    }
    grid.add(row, column, value);
    if (content[i] === delimiter) {
      column++;
      if (++i === content.length) grid.add(row, column, "");
    } else {
      if (content[i] === "\r" && content[i + 1] === "\n") i++;
      i++;
      row++;
      column = 0;
    }
  }
  return grid.table;
}
