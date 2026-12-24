import assert from "node:assert/strict";
import test from "node:test";
import { columnName, parseDelimited, PreviewGrid } from "./table.ts";

test("delimited tables handle quoted newlines, UTF-8 BOM, empty cells, escaped quotes and literal formulas", () => {
  assert.deepEqual(parseDelimited('\ufeff编号,"名,称",备注\r\n1,"a""b","中\n文"\r\n,=1+1,', "csv").rows,
    [["编号", "名,称", "备注"], ["1", 'a"b', "中\n文"], ["", "=1+1", ""]]);
  assert.deepEqual(parseDelimited('a\tb\t\r\n"c\td"\t2\n', "tsv").rows, [["a", "b", ""], ["c\td", "2"]]);
  for (const input of ['"bad', 'a"b', '"a"z,b']) assert.equal(parseDelimited(input, "csv"), null);
  assert.equal(columnName(0), "A");
  assert.equal(columnName(25), "Z");
  assert.equal(columnName(26), "AA");
  assert.equal(columnName(49), "AX");
});

test("delimited and OOXML grids share bounds for sparse coordinates and repeated strings", () => {
  const table = parseDelimited(("a,".repeat(55) + "\n").repeat(205), "csv");
  assert.equal(table.columns, 50);
  assert.equal(table.rows.length, 200);
  assert.equal(table.truncated, true);
  const grid = new PreviewGrid();
  const long = "值".repeat(10000);
  for (let i = 0; i < 200; i++) grid.add(i, 0, long);
  grid.add(999999, 16000, "irrelevant");
  assert.equal(grid.table.truncated, true);
  assert.equal(grid.table.rows[0][0].length, 4097);
  assert.equal(grid.table.rows.length, 200);
  assert.ok(Buffer.byteLength(JSON.stringify(grid.table)) < 1024 * 1024);
});
