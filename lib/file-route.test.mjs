import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, {
  alias: { "@": path.resolve(".") },
});
const { GET, PUT } = await jiti.import("../app/api/files/[...path]/route.ts");
const { PPT_PREVIEW_MAX_BYTES } = await jiti.import("./file-types.ts");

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
