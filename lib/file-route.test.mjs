import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { workbookFixture } from "./file-preview/fixtures/workbook.mjs";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, {
  alias: { "@": path.resolve(".") },
});
const { GET, PUT } = await jiti.import("../app/api/files/[...path]/route.ts");
const { PPT_PREVIEW_MAX_BYTES, XLSX_PREVIEW_MAX_BYTES } = await jiti.import("./file-types.ts");

function createFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-route-"));
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  t.after(() => {
    globalThis.__piAllowedRootsCache = undefined;
    fs.rmSync(base, { recursive: true, force: true });
  });
  globalThis.__piAllowedRootsCache = {
    roots: new Set([allowed.replace(/\\/g, "/")]),
    expiresAt: Date.now() + 60_000,
  };
  return { allowed, outside };
}

function pathSegments(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^\/+/, "").split("/");
}

function requestFor(filePath, options = {}) {
  const url = new URL("http://localhost:30141/api/files/test");
  if (options.type) url.searchParams.set("type", options.type);
  if (options.sessionId) url.searchParams.set("sessionId", options.sessionId);
  if (options.htmlAsset !== undefined) url.searchParams.set("htmlAsset", options.htmlAsset);
  if (options.sheet !== undefined) url.searchParams.set("sheet", options.sheet);
  if (options.reveal) url.searchParams.set("reveal", "1");
  if (options.systemOpen) url.searchParams.set("systemOpen", "1");
  return new NextRequest(url, {
    method: options.method ?? "GET",
    headers: {
      host: "localhost:30141",
      ...(options.headers ?? {}),
    },
    body: options.body,
  });
}

function contextFor(filePath) {
  return { params: Promise.resolve({ path: pathSegments(filePath) }) };
}

test("HTML preview reads only sibling and nested images and styles, without escaping its document directory", async t => {
  const { allowed, outside } = createFixture(t);
  const directory = path.join(allowed, "报告 文件");
  const html = path.join(directory, "index.html");
  fs.mkdirSync(path.join(directory, "子目录"), { recursive: true });
  fs.writeFileSync(html, "<!doctype html>");
  fs.writeFileSync(path.join(directory, "子目录", "绿色 图标.png"), "png fixture");
  fs.writeFileSync(path.join(directory, "gcov.css"), "body{color:red}");
  fs.writeFileSync(path.join(directory, "other.txt"), "not an asset");
  fs.writeFileSync(path.join(allowed, "other.png"), "outside document");
  fs.writeFileSync(path.join(outside, "other.png"), "outside root");
  fs.symlinkSync(outside, path.join(directory, "escape"), process.platform === "win32" ? "junction" : "dir");
  const asset = htmlAsset => GET(requestFor(html, { type: "read", htmlAsset }), contextFor(html));
  const image = await asset("子目录/绿色 图标.png");
  assert.equal(image.headers.get("content-disposition"), "attachment");
  assert.equal(await image.text(), "png fixture");
  assert.equal(await (await asset("gcov.css")).text(), "body{color:red}");
  for (const blocked of ["../other.png", "escape/other.png", "other.txt", "index.html", "/root.png", "C:\\other.png", "https://example.org/img.png"]) {
    assert.equal((await asset(blocked)).status, 403, blocked);
  }
  assert.equal((await asset("missing.png")).status, 404);
});

test("metadata distinguishes an unmounted device from a missing file without probing unauthorized targets", async t => {
  const { allowed, outside } = createFixture(t);
  const target = path.join(allowed, "offline.md");
  const original = fs.statSync;
  let probes = 0;
  t.mock.method(fs, "statSync", (file, ...args) => {
    if (String(file).endsWith("offline.md")) {
      probes++;
      throw Object.assign(new Error("device not present"), { code: "ENODEV" });
    }
    return original(file, ...args);
  });
  const meta = file => GET(requestFor(file, { type: "meta" }), contextFor(file));
  assert.equal((await meta(path.join(outside, "offline.md"))).status, 403);
  assert.equal(probes, 0);
  const response = await meta(target);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "FILE_DRIVE_UNAVAILABLE");
  assert.equal((await meta(path.join(allowed, "deleted.md"))).status, 404);
});

test("system-open metadata authorizes existing files and excludes executables", async (t) => {
  const { allowed, outside } = createFixture(t);
  const filePath = path.join(allowed, "budget.xlsx");
  const outsidePath = path.join(outside, "budget.xlsx");
  const executablePath = path.join(allowed, "installer.msi");
  const nonDocumentPath = path.join(allowed, "unrecognized.data");
  fs.writeFileSync(filePath, "safe fixture");
  fs.writeFileSync(outsidePath, "outside fixture");
  fs.writeFileSync(executablePath, "inert installer fixture");
  fs.writeFileSync(nonDocumentPath, Buffer.from([0x4d, 0x5a, 0, 0]));
  const request = target => GET(requestFor(target, { type: "meta", systemOpen: true }), contextFor(target));

  const response = await request(filePath);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { systemOpenPath: fs.realpathSync(filePath).replaceAll("\\", "/") });
  assert.equal((await request(path.join(allowed, "missing.xlsx"))).status, 404);
  assert.equal((await request(outsidePath)).status, 403);
  assert.equal((await request(allowed)).status, 400);
  for (const blocked of [executablePath, nonDocumentPath]) {
    const metadata = await request(blocked);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), { systemOpenPath: null });
  }
});

test("file route accepts 1 MiB UTF-8 text and rejects larger reads and saves", async (t) => {
  const { allowed } = createFixture(t);
  const filePath = path.join(allowed, "limit.txt");
  const content = "中".repeat(Math.floor(1024 * 1024 / 3)) + "x";
  assert.equal(Buffer.byteLength(content, "utf8"), 1024 * 1024);
  fs.writeFileSync(filePath, content);

  const readResponse = await GET(requestFor(filePath, { type: "read" }), contextFor(filePath));
  assert.equal(readResponse.status, 200);
  const initial = await readResponse.json();
  assert.equal(initial.content, content);

  const edited = content.replace(/x$/, "y");
  const saveResponse = await PUT(requestFor(filePath, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: edited, expectedVersion: initial.version }),
  }), contextFor(filePath));
  assert.equal(saveResponse.status, 200);
  const saved = await saveResponse.json();
  assert.equal(fs.readFileSync(filePath, "utf8"), edited);

  const oversizedSave = await PUT(requestFor(filePath, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: edited + "z", expectedVersion: saved.version }),
  }), contextFor(filePath));
  assert.equal(oversizedSave.status, 413);
  assert.equal((await oversizedSave.json()).code, "FILE_TOO_LARGE");
  assert.equal(fs.readFileSync(filePath, "utf8"), edited);

  fs.appendFileSync(filePath, "z");
  const oversizedRead = await GET(requestFor(filePath, { type: "read" }), contextFor(filePath));
  assert.equal(oversizedRead.status, 413);
  assert.match((await oversizedRead.json()).error, /1MB/);
});

test("file route reads versioned text and performs save/conflict/force flow", async (t) => {
  const { allowed } = createFixture(t);
  const filePath = path.join(allowed, "route.txt");
  fs.writeFileSync(filePath, "disk v1");

  const readResponse = await GET(
    requestFor(filePath, { type: "read" }),
    contextFor(filePath),
  );
  assert.equal(readResponse.status, 200);
  const initial = await readResponse.json();
  assert.equal(initial.content, "disk v1");
  assert.match(initial.version, /^[a-f0-9]{64}$/);
  assert.equal(Number.isNaN(Date.parse(initial.mtime)), false);

  const saveResponse = await PUT(
    requestFor(filePath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "saved v2", expectedVersion: initial.version }),
    }),
    contextFor(filePath),
  );
  assert.equal(saveResponse.status, 200);
  const saved = await saveResponse.json();
  assert.equal(saved.content, "saved v2");
  assert.notEqual(saved.version, initial.version);

  fs.writeFileSync(filePath, "external v3");
  const conflictResponse = await PUT(
    requestFor(filePath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "stale local", expectedVersion: saved.version }),
    }),
    contextFor(filePath),
  );
  assert.equal(conflictResponse.status, 409);
  const conflict = await conflictResponse.json();
  assert.equal(conflict.code, "FILE_CONFLICT");
  assert.match(conflict.currentVersion, /^[a-f0-9]{64}$/);
  assert.equal(fs.readFileSync(filePath, "utf8"), "external v3");

  const forceResponse = await PUT(
    requestFor(filePath, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "forced local",
        expectedVersion: saved.version,
        force: true,
      }),
    }),
    contextFor(filePath),
  );
  assert.equal(forceResponse.status, 200);
  assert.equal(fs.readFileSync(filePath, "utf8"), "forced local");
});

test("file PUT never grants write access from a sessionId reference", async (t) => {
  const { outside } = createFixture(t);
  const filePath = path.join(outside, "referenced.txt");
  fs.writeFileSync(filePath, "read only");
  const expectedVersion = "0".repeat(64);

  const response = await PUT(
    requestFor(filePath, {
      method: "PUT",
      sessionId: "pretend-session-reference",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "should fail", expectedVersion }),
    }),
    contextFor(filePath),
  );

  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "FILE_ACCESS_DENIED");
  assert.equal(fs.readFileSync(filePath, "utf8"), "read only");
});

test("file route serves PPTX metadata and JSON slide previews while enforcing access and validation", async (t) => {
  const { allowed, outside } = createFixture(t);
  const zip = new JSZip();
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
  );
  zip.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="7620000" cy="952500"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>Hello PPT Route</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`,
  );
  const pptxPath = path.join(allowed, "deck.pptx");
  fs.writeFileSync(pptxPath, await zip.generateAsync({ type: "nodebuffer" }));

  const metaRes = await GET(requestFor(pptxPath, { type: "meta" }), contextFor(pptxPath));
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.language, "powerpoint");
  assert.equal(meta.previewKind, "pptx");
  assert.equal(meta.mime, "application/vnd.openxmlformats-officedocument.presentationml.presentation");

  const previewRes = await GET(requestFor(pptxPath, { type: "preview" }), contextFor(pptxPath));
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get("x-content-type-options"), "nosniff");
  const preview = await previewRes.json();
  assert.equal(preview.format, "pptx");
  assert.equal(preview.slideWidth, 1280);
  assert.equal(preview.slides.length, 1);
  assert.equal(preview.slides[0].elements[0].textBody.paragraphs[0].runs[0].text, "Hello PPT Route");

  const outsidePptx = path.join(outside, "secret.pptx");
  fs.copyFileSync(pptxPath, outsidePptx);
  const forbiddenRes = await GET(requestFor(outsidePptx, { type: "preview" }), contextFor(outsidePptx));
  assert.equal(forbiddenRes.status, 403);

  // Supply a session file for lookup while exercising the actual reference check.
  const sessionId = "01234567-89ab-4cde-8f01-234567890abc";
  const sessionFile = path.join(allowed, "fixture-session.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  fs.writeFileSync(sessionFile, [
    { type: "session", version: 3, id: sessionId, timestamp, cwd: allowed },
    { type: "message", id: "01abcdef", parentId: null, timestamp, message: { role: "user", content: outsidePptx } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const oldSessionPaths = globalThis.__piSessionPathCache;
  globalThis.__piSessionPathCache = new Map([[sessionId, sessionFile]]);
  t.after(() => { globalThis.__piSessionPathCache = oldSessionPaths; });
  const referenceRes = await GET(requestFor(outsidePptx, { type: "preview", sessionId }), contextFor(outsidePptx));
  assert.equal(referenceRes.status, 200);
  assert.equal((await referenceRes.json()).slides.length, 1);
  const systemOpenRes = await GET(requestFor(outsidePptx, { type: "meta", sessionId, systemOpen: true }), contextFor(outsidePptx));
  assert.equal(systemOpenRes.status, 403, "session references do not extend the shell handoff allow-list");
  const unreferencedPptx = path.join(outside, "unreferenced.pptx");
  fs.copyFileSync(pptxPath, unreferencedPptx);
  const unreferencedRes = await GET(requestFor(unreferencedPptx, { type: "preview", sessionId }), contextFor(unreferencedPptx));
  assert.equal(unreferencedRes.status, 403);

  const oversizedPath = path.join(allowed, "oversized.ppt");
  fs.writeFileSync(oversizedPath, "");
  fs.truncateSync(oversizedPath, PPT_PREVIEW_MAX_BYTES + 1);
  const oversizedRes = await GET(requestFor(oversizedPath, { type: "preview" }), contextFor(oversizedPath));
  assert.equal(oversizedRes.status, 413);
  assert.match((await oversizedRes.json()).error, /50MB/);

  const corruptPath = path.join(allowed, "corrupt.pptx");
  fs.writeFileSync(corruptPath, "corrupted bytes");
  const corruptRes = await GET(requestFor(corruptPath, { type: "preview" }), contextFor(corruptPath));
  assert.equal(corruptRes.status, 422);
  assert.match((await corruptRes.json()).error, /valid PPTX/i);
});

function grantReference(t, allowed, files) {
  const sessionId = "1a710000-89ab-4cde-8f01-234567890abc";
  const sessionFile = path.join(allowed, "preview-session.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  fs.writeFileSync(sessionFile, [
    { type: "session", version: 3, id: sessionId, timestamp, cwd: allowed },
    { type: "message", id: "11abcdef", parentId: null, timestamp, message: { role: "assistant", content: files.join("\n") } },
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
  const previous = globalThis.__piSessionPathCache;
  globalThis.__piSessionPathCache = new Map([[sessionId, sessionFile]]);
  t.after(() => { globalThis.__piSessionPathCache = previous; });
  return sessionId;
}

function get(file, type, options = {}) {
  return GET(requestFor(file, { ...options, type }), contextFor(file));
}

test("XLSX resolves relationships on demand, preserves coordinates, limits the grid and never evaluates formulas", async t => {
  const { allowed, outside } = createFixture(t);
  const file = path.join(allowed, "数据 表.XLSX");
  fs.writeFileSync(file, await workbookFixture());
  const meta = await (await get(file, "meta")).json();
  assert.equal(meta.access, "workspace");
  assert.equal(meta.previewKind, "xlsx");
  assert.equal(meta.mime, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const response = await get(file, "preview");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const table = await response.json();
  assert.deepEqual(table.sheets, ["明细", "Summary"]);
  assert.equal(table.sheet, 0);
  assert.deepEqual(table.rows[0], ["中文测试", "", "42.5", "TRUE"]);
  assert.deepEqual(table.rows[1], []);
  assert.deepEqual(table.rows[2], ["", "2024-01-01", "2024-01-01 12:00:00", "85", null]);
  assert.deepEqual(table.formulas, ["D3", "E3"]);
  assert.doesNotMatch(JSON.stringify(table), /WEBSERVICE|invalid\.example|第二页/);
  assert.equal(table.truncated, true);
  assert.equal(table.rows.length, 200);
  assert.equal(table.columns, 50);
  assert.equal(table.rows[199][49], "last");
  const second = await (await get(file, "preview", { sheet: 1 })).json();
  assert.deepEqual(second.rows, [[], ["", "第二页"]]);
  assert.equal(second.truncated, false);
  for (const sheet of [2, -1, "1.2", "0x1", "../sheet1.xml"]) {
    assert.equal((await get(file, "preview", { sheet })).status, 400);
  }
  const ref = path.join(outside, "报表.xlsx");
  const sibling = path.join(outside, "报表2.xlsx");
  fs.copyFileSync(file, ref);
  fs.copyFileSync(file, sibling);
  const sessionId = grantReference(t, allowed, [ref]);
  const otherId = "1a710000-89ab-4cde-8f01-234567890abd";
  const otherSession = path.join(allowed, "other.jsonl");
  fs.writeFileSync(otherSession, fs.readFileSync(path.join(allowed, "preview-session.jsonl"), "utf8")
    .replace(sessionId, otherId).replace("报表.xlsx", "报表2.xlsx"));
  globalThis.__piSessionPathCache.set(otherId, otherSession);
  assert.equal((await get(ref, "meta", { reveal: true, sessionId: otherId })).status, 403);
  assert.equal((await get(sibling, "meta", { reveal: true, sessionId: otherId })).status, 200);
  assert.equal((await get(ref, "preview")).status, 403);
  assert.equal((await get(sibling, "preview", { sessionId })).status, 403);
  assert.equal((await get(ref, "preview", { sessionId: "unrelated" })).status, 403);
  const preview = await get(ref, "preview", { sessionId, sheet: 1 });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).rows[1][1], "第二页");
  assert.equal((await (await get(ref, "meta", { sessionId })).json()).access, "reference");
  const selection = await get(ref, "meta", { reveal: true, sessionId });
  assert.equal(selection.status, 200);
  assert.equal(selection.headers.get("cache-control"), "no-store");
  assert.deepEqual(await selection.json(), { revealPath: fs.realpathSync(ref).replaceAll("\\", "/") });
  for (const options of [{ systemOpen: true, sessionId }, { systemOpen: true, reveal: true, sessionId },
    { reveal: true }, { reveal: true, sessionId: "unrelated" }]) {
    const denied = await get(ref, "meta", options);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, "FILE_OUTSIDE_WORKSPACE");
  }
  assert.equal((await get(sibling, "meta", { reveal: true, sessionId })).status, 403);
  const link = path.join(allowed, "escape");
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  const escaped = path.join(link, "报表.xlsx");
  for (const type of ["preview", "read", "download", "meta"]) {
    assert.equal((await get(escaped, type, { sessionId })).status, 403);
  }
  assert.equal((await get(escaped, "meta", { reveal: true, sessionId })).status, 403);
  assert.equal((await get(escaped, "meta", { systemOpen: true, sessionId })).status, 403);
});

test("reveal cannot expand a session reference to a folder or a redirected target", async t => {
  const { allowed, outside } = createFixture(t);
  const target = path.join(outside, "reports");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "summary.md"), "# Report");
  const link = path.join(outside, "redirect");
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  const redirected = path.join(link, "summary.md");
  const missing = path.join(outside, "removed.md");
  const sessionId = grantReference(t, allowed, [target, redirected, missing]);
  const options = { reveal: true, sessionId };
  assert.equal((await get(target, "meta", options)).status, 403);
  assert.equal((await get(target, "list", options)).status, 403);
  assert.equal((await get(redirected, "meta", options)).status, 403);
  assert.equal((await get(missing, "meta", options)).status, 404);
  assert.deepEqual(await (await get(allowed, "meta", options)).json(), {
    revealPath: fs.realpathSync(allowed).replaceAll("\\", "/"),
  });
});

test("XLSX rejects corrupt, encrypted, external and excessive parts without reading an unselected worksheet", async t => {
  const { allowed } = createFixture(t);
  const file = path.join(allowed, "book.xlsx");
  const expectError = async (bytes, status, code, sheet = 0) => {
    fs.writeFileSync(file, bytes);
    const response = await get(file, "preview", { sheet });
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  };
  await expectError("bad", 422, "PREVIEW_CORRUPT");
  await expectError(Buffer.from("d0cf11e0a1b11ae1", "hex"), 415, "PREVIEW_UNSUPPORTED");
  const macro = await workbookFixture({ configure: zip => zip.file("xl/vbaProject.bin", "inert") });
  await expectError(macro, 415, "PREVIEW_UNSUPPORTED");
  for (const target of ['TargetMode="External" Target="https://invalid.example/out"', 'Target="../../escape.xml"', 'Target="worksheets/missing.xml"']) {
    const bad = await workbookFixture({ configure: zip => zip.file("xl/_rels/workbook.xml.rels",
      '<Relationships><Relationship Id="rId8" Type="worksheet" ' + target + '/></Relationships>') });
    await expectError(bad, 422, "PREVIEW_CORRUPT");
  }
  const second = await workbookFixture({ second: '<!DOCTYPE entity><worksheet />' });
  await expectError(second, 422, "PREVIEW_CORRUPT", 1);
  assert.equal((await get(file, "preview")).status, 200);
  for (const first of [
    "<worksheet>" + "<a>".repeat(65) + "</a>".repeat(65) + "</worksheet>",
    "<worksheet>" + "<a/>".repeat(100001) + "</worksheet>",
    "<worksheet><sheetData>" + ("<row>" + "<c/>".repeat(13000) + "</row>").repeat(4) + "</sheetData></worksheet>",
    "<worksheet>" + " ".repeat(10 * 1024 * 1024) + "</worksheet>",
  ]) await expectError(await workbookFixture({ first }), 413, "PREVIEW_TOO_LARGE");
  const tooMany = await workbookFixture();
  tooMany.writeUInt16LE(4097, tooMany.length - 12);
  await expectError(tooMany, 413, "PREVIEW_TOO_LARGE");
  const inflated = await workbookFixture();
  inflated.writeUInt32LE(65 * 1024 * 1024, inflated.indexOf(Buffer.from("504b0102", "hex")) + 24);
  await expectError(inflated, 413, "PREVIEW_TOO_LARGE");
  fs.truncateSync(file, XLSX_PREVIEW_MAX_BYTES + 1);
  const oversized = await get(file, "preview");
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, "PREVIEW_TOO_LARGE");
  fs.writeFileSync(file, await workbookFixture({ date1904: true, first: '<worksheet><sheetData><row><c s="1"><v>0</v></c></row></sheetData></worksheet>' }));
  assert.equal((await (await get(file, "preview")).json()).rows[0][0], "1904-01-01");
});

test("silent MP4 and WebM are listed, authorized, streamed, seekable, and cancellable", async t => {
  const { allowed, outside } = createFixture(t);
  const refs = ["mp4", "webm"].map(ext => path.join(outside, "silent." + ext));
  const sessionId = grantReference(t, allowed, refs);
  for (const ref of refs) {
    const name = path.basename(ref);
    const file = path.join(allowed, name);
    const bytes = fs.readFileSync(new URL("./file-preview/fixtures/" + name, import.meta.url));
    const mp4 = name.endsWith("mp4");
    assert.equal(bytes.includes(mp4 ? "avc1" : "V_VP9"), true);
    assert.equal(bytes.includes(mp4 ? "soun" : "A_OPUS"), false);
    const mime = mp4 ? "video/mp4" : "video/webm";
    fs.writeFileSync(file, bytes);
    fs.copyFileSync(file, ref);
    const listing = await (await get(allowed, "list")).json();
    assert.ok(listing.entries.some(entry => entry.name === name && !entry.isDir));
    assert.equal((await get(ref, "read")).status, 403);
    const meta = await (await get(ref, "meta", { sessionId })).json();
    assert.equal(meta.viewer, "video");
    assert.equal(meta.mime, mime);
    assert.equal(meta.access, "reference");
    assert.equal((await get(ref, "meta", { sessionId, systemOpen: true })).status, 403);
    const full = await get(file, "read");
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), mime);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
    for (const [range, start, end] of [["bytes=10-42", 10, 42], ["bytes=-32", bytes.length - 32, bytes.length - 1], ["bytes=99-", 99, bytes.length - 1]]) {
      const res = await get(ref, "read", { sessionId, headers: { range } });
      assert.equal(res.status, 206);
      assert.equal(res.headers.get("content-range"), "bytes " + start + "-" + end + "/" + bytes.length);
      assert.equal(Number(res.headers.get("content-length")), end - start + 1);
      assert.equal(res.headers.get("content-type"), mime);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes.subarray(start, end + 1));
    }
    for (const range of ["bytes=-", "bytes=8-2", "bytes=999999-", "bytes=0-1,4-5"]) {
      const res = await get(file, "read", { headers: { range } });
      assert.equal(res.status, 416);
      assert.equal(res.headers.get("content-range"), "bytes */" + bytes.length);
    }
    const download = await get(ref, "download", { sessionId });
    assert.equal(download.headers.get("content-type"), mime);
    assert.match(download.headers.get("content-disposition"), /^attachment/);
    await download.body.cancel();
    fs.truncateSync(file, 16 * 1024 * 1024);
    const reader = (await get(file, "read")).body.getReader();
    const chunk = await reader.read();
    assert.ok(chunk.value.byteLength <= 64 * 1024);
    await reader.cancel();
  }
});

test("media readers apply backpressure and close the underlying file on cancellation", async t => {
  const { allowed } = createFixture(t);
  const file = path.join(allowed, "large.mp4");
  fs.copyFileSync(new URL("./file-preview/fixtures/silent.mp4", import.meta.url), file);
  fs.truncateSync(file, 32 * 1024 * 1024);
  const createReadStream = fs.createReadStream;
  let stream;
  t.mock.method(fs, "createReadStream", (...args) => {
    stream = createReadStream(...args);
    return stream;
  });
  const response = await get(file, "read");
  const reader = response.body.getReader();
  await reader.read();
  // With a slow consumer the filesystem must stop after the small read-ahead buffer.
  await new Promise(resolve => setTimeout(resolve, 100));
  const closed = new Promise(resolve => stream.once("close", resolve));
  try {
    assert.equal(stream.isPaused(), true);
    assert.ok(stream.bytesRead <= 256 * 1024, "bounded read ahead, got " + stream.bytesRead);
  } finally {
    await reader.cancel();
    await closed;
  }
  assert.equal(stream.closed, true);
  assert.equal(stream.destroyed, true);
});

test("PDF, image, audio and DOCX keep their existing read and preview contracts", async t => {
  const { allowed } = createFixture(t);
  for (const [name, mime] of [["preview.pdf", "application/pdf"], ["icon.png", "image/png"], ["clip.weba", "audio/webm"], ["clip.mp3", "audio/mpeg"]]) {
    const file = path.join(allowed, name);
    // Inert bytes exercise transport only. No audio track is played or downloaded.
    fs.writeFileSync(file, "fixture");
    const response = await get(file, "read", { headers: { range: "bytes=1-3" } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-type"), mime);
    assert.equal(await response.text(), "ixt");
  }
  const file = path.join(allowed, "report.docx");
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>安全预览</w:t></w:r></w:p></w:body></w:document>');
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
  const result = await get(file, "preview");
  assert.equal(result.status, 200);
  assert.match(result.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(await result.text(), /安全预览/);
});
