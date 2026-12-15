import test from "node:test";
import { pdfFixture } from "../../scripts/studio/document-fixtures.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import JSZip from "jszip";
import { createJiti } from "jiti";

// readChild takes the canonical root returned by allowedProject. Match the
// native realpath even when Windows exposes TEMP through an 8.3 alias.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "piora-studio-library-")));
const folder = join(base, "project");
mkdirSync(folder);
process.env.PI_CODING_AGENT_DIR = join(base, "agent");
const jiti = createJiti(import.meta.url);
const { transact, write } = await jiti.import("./database.ts");
const { putSource, deleteSource, search, sourceText } = await jiti.import("./library.ts");
const { extractDocument } = await jiti.import("./documents.ts");
const { pathParts, readChild, digest } = await jiti.import("./files.ts");
test.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

test("Chinese across a chunk boundary, Latin, exact offsets, scopes, updates, deletion and FTS punctuation", () => {
  const body = "a".repeat(847) + "顾青山把账本藏在渡口。\nThe autumn crossing.";
  const first = write(db => putSource(db, { kind: "note", title: "Chapter", body }));
  const other = write(db => putSource(db, { kind: "note", title: "Other", body: "渡口 airship" }));
  const [hit] = transact(db => search(db, "顾青山把账本", [first.id]));
  assert.ok(hit.text.includes("顾青山把账本"));
  assert.equal(hit.text, body.slice(hit.offset, hit.offset + hit.text.length));
  assert.equal(hit.digest, first.digest);
  assert.equal(transact(db => search(db, "crossing", [first.id]))[0].sourceId, first.id);
  assert.deepEqual(transact(db => search(db, "渡口", [])), []);
  assert.deepEqual(transact(db => search(db, "airship", [first.id])), []);
  assert.deepEqual(transact(db => search(db, '"""*()-')), []);
  const second = write(db => putSource(db, { ...first, body: "New material" }));
  assert.equal(second.revision, 2);
  assert.equal(write(db => putSource(db, { ...second, body: "New material" })).revision, 2);
  assert.throws(() => write(db => putSource(db, { ...first, body: "stale" })), { status: 409 });
  assert.equal(transact(db => sourceText(db, first.id)).body, "New material");
  assert.deepEqual(transact(db => search(db, "渡口")).map(h => h.sourceId), [other.id]);
  write(db => deleteSource(db, other.id, other.revision));
  assert.deepEqual(transact(db => search(db, "渡口")), []);
});
test("project files require relative, non-private paths; links outside the selected project are denied", async () => {
  for (const path of ["../secret", "./notes", "E:\\data", "a//b", ".env.local", "C:foo", "docs/.git/config", "a.txt:stream", "file.pem", "AUX", "sub/.. "]) assert.throws(() => pathParts(path));
  writeFileSync(join(folder, "data.txt"), "hello");
  assert.equal((await readChild(folder, "data.txt")).digest, digest("hello"));
  const other = join(base, "outside");
  mkdirSync(other);
  writeFileSync(join(other, "outside.txt"), "out");
  symlinkSync(other, join(folder, "external"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(readChild(folder, "external/outside.txt"), { status: 403 });
});
test("DOCX text and shared, inline and numeric XLSX cell values only, with no formula execution", async () => {
  const word = new JSZip();
  word.file("word/document.xml", '<w:document><w:p><w:r><w:t>读书 &amp; 写作</w:t></w:r></w:p></w:document>');
  assert.equal(await extractDocument("a.docx", await word.generateAsync({ type: "nodebuffer" })), "读书 & 写作");
  const book = new JSZip();
  book.file("xl/sharedStrings.xml", "<sst><si><t>作品</t></si></sst>");
  book.file("xl/worksheets/sheet1.xml", '<sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>Name</t></is></c><c><f>2*6</f><v>12</v></c></row></sheetData>');
  const sheet = await extractDocument("data.xlsx", await book.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  assert.ok(sheet.includes("作品\tName\t12"));
  assert.ok(!sheet.includes("2*6"));
  word.file("word/document.xml", "<!DOCTYPE hostile><doc/>");
  await assert.rejects(extractDocument("b.docx", await word.generateAsync({ type: "nodebuffer" })), /declarations/);
  await assert.rejects(extractDocument("a.dat", Buffer.of(2)));
  await assert.rejects(extractDocument("a.md", Buffer.alloc(9 * 1024 * 1024)));
});

test("imports a real searchable PDF page and retains the page number", async () => {
  assert.match(await extractDocument("test.pdf", pdfFixture()), /\[1\]\s+Piora workspace/);
});
