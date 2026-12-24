import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { openLinkedFile, openFileWithSystemDefaultApp, buildFileMetaUrl, revealFile } = await jiti.import("./open-linked-file.ts");
const { getFileApiUrl } = await jiti.import("../file-paths.ts");
const approved = path => Response.json({ systemOpenPath: path });

test("the card, preview and download preserve the same UNC path and session", () => {
  const path = "\\\\server\\share\\annual report.pdf";
  const route = "/api/files/%2F%2Fserver/share/annual%20report.pdf";
  assert.equal(buildFileMetaUrl(path, { sessionId: "src" }), route + "?type=meta&sessionId=src");
  for (const type of ["read", "preview", "watch", "download"]) {
    assert.equal(getFileApiUrl(path, type, "src"), route + "?type=" + type + "&sessionId=src");
  }
});

test("previewable files route directly to built-in viewer without fetching metadata or calling desktop openPath", async () => {
  let fetched = 0;
  let opened = 0;
  const fetchImpl = async () => { fetched += 1; return new Response("{}", { status: 200 }); };
  const desktop = { openPath: async () => { opened += 1; return true; } };

  for (const filePath of ["C:/repo/README.md", "C:/repo/src/app.ts", "C:/repo/deck.pptx", "C:/repo/spec.docx", "C:/repo/diagram.png", "C:/repo/sheet.xlsx", "C:/repo/video.mp4", "C:/repo/file.webm"]) {
    const outcome = await openLinkedFile({ filePath, desktop, fetchImpl });
    assert.deepEqual(outcome, { kind: "built-in" });
  }
  assert.equal(fetched, 0);
  assert.equal(opened, 0);
});

test("unsupported non-executable files validate server allow-list before opening in the system default app", async () => {
  const calls = [];
  const outcome = await openLinkedFile({
    filePath: "C:/repo/reports/latest.xls",
    fetchImpl: async (url, options) => {
      calls.push([String(url), options.cache, options.redirect]);
      return approved("C:/repo/reports/budget.xls");
    },
    desktop: {
      openPath: async (filePath) => {
        calls.push(filePath);
        return true;
      },
    },
  });

  assert.deepEqual(outcome, { kind: "opened-external", filePath: "C:/repo/reports/latest.xls" });
  assert.deepEqual(calls, [
    ["/api/files/C%3A/repo/reports/latest.xls?type=meta&systemOpen=1", "no-store", "error"],
    "C:/repo/reports/budget.xls",
  ]);
});

test("denied, missing, non-desktop, and failed system-app launches report explicit errors and never bypass allow-list", async () => {
  let openCalls = 0;
  const desktop = { openPath: async () => { openCalls += 1; return true; } };

  const denied = await openFileWithSystemDefaultApp({
    filePath: "C:/outside/secret.xlsx",
    fetchImpl: async () => new Response(JSON.stringify({ error: "Access denied" }), { status: 403 }),
    desktop,
  });
  assert.equal(denied.kind, "external-failed");
  assert.equal(denied.reason, "denied");
  assert.equal(denied.errorMessage, "Access denied");
  assert.equal(openCalls, 0);

  const missing = await openFileWithSystemDefaultApp({
    filePath: "C:/repo/missing.xlsx",
    fetchImpl: async () => new Response(JSON.stringify({ error: "File not found" }), { status: 404 }),
    desktop,
  });
  assert.equal(missing.kind, "external-failed");
  assert.equal(missing.reason, "missing");
  assert.equal(openCalls, 0);

  const webOnly = await openFileWithSystemDefaultApp({
    filePath: "C:/repo/sheet.xlsx",
    fetchImpl: async () => approved("C:/repo/sheet.xlsx"),
    desktop: {},
  });
  assert.equal(webOnly.kind, "external-failed");
  assert.equal(webOnly.reason, "desktop-only");

  const failed = await openFileWithSystemDefaultApp({
    filePath: "C:/repo/sheet.xlsx",
    fetchImpl: async () => approved("C:/repo/sheet.xlsx"),
    desktop: { openPath: async () => false },
  });
  assert.equal(failed.kind, "external-failed");
  assert.equal(failed.reason, "open-failed");
});

test("executable formats never launch automatically via openPath and stay on the safe built-in viewer path", async () => {
  let openCalls = 0;
  for (const filePath of ["C:/repo/setup.exe", "C:/repo/installer.msi", "C:/repo/lib.dll", "C:/repo/run.bat", "C:/repo/payload.bin"]) {
    const outcome = await openLinkedFile({
      filePath,
      fetchImpl: async () => new Response("{}", { status: 200 }),
      desktop: { openPath: async () => { openCalls += 1; return true; } },
    });
    assert.deepEqual(outcome, { kind: "built-in" });
  }
  assert.equal(openCalls, 0);
});

test("native handoff requires usable metadata and is cancelled if the viewer goes away", async () => {
  let openCalls = 0;
  const filePath = "C:/repo/sheet.xlsx";
  const desktop = { openPath: async () => { openCalls += 1; return true; } };
  for (const [response, reason] of [
    [approved(null), "executable"],
    [approved("C:/repo/tool.exe"), "executable"],
    [Response.json({ size: 128 }), "meta-error"],
    [approved("sheet.xlsx"), "meta-error"],
  ]) {
    const outcome = await openFileWithSystemDefaultApp({ filePath, desktop, fetchImpl: async () => response });
    assert.equal(outcome.reason, reason);
  }
  const controller = new AbortController();
  const cancelled = await openFileWithSystemDefaultApp({
    filePath, desktop, signal: controller.signal,
    fetchImpl: async () => { controller.abort(); return approved(filePath); },
  });
  assert.equal(cancelled.reason, "meta-error");
  assert.equal(openCalls, 0);
});
test("system actions distinguish a root denial from OS access errors, and reveal only the approved real path", async () => {
  const calls = [];
  const filePath = "C:/local/track.xlsx";
  const desktop = { revealPath: async p => calls.push(p), openPath: async p => calls.push(p) };
  for (const [code, reason] of [["FILE_OUTSIDE_WORKSPACE", "outside-workspace"], ["FILE_ACCESS_DENIED", "os-denied"], [undefined, "denied"]]) {
    for (const action of [openFileWithSystemDefaultApp, revealFile]) {
      const result = await action({ filePath, desktop, fetchImpl: async () => Response.json({ code }, { status: 403 }) });
      assert.equal(result.reason, reason);
    }
  }
  assert.deepEqual(calls, []);
  await revealFile({ filePath, desktop, fetchImpl: async url => {
    assert.equal(url, "/api/files/C%3A/local/track.xlsx?type=meta&reveal=1");
    return Response.json({ revealPath: "C:/local/resolved.xlsx" });
  } });
  assert.deepEqual(calls, ["C:/local/resolved.xlsx"]);
});
