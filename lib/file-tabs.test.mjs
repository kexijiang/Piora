import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { openFileTab, updateInlineHtmlTab } = await jiti.import("./file-tabs.ts");

const htmlFile = { id: "file:/project/report.html", label: "report.html", filePath: "/project/report.html" };

test("HTML chat opens reuse one preview tab and clear prior line navigation", () => {
  const preview = openFileTab([], htmlFile, { modeHint: "preview" });
  assert.equal(preview.length, 1);
  assert.equal(preview[0].initialDisplayMode, "preview");

  const located = openFileTab(preview, htmlFile, { line: 42, column: 3 });
  assert.equal(located.length, 1);
  assert.equal(located[0].initialDisplayMode, "source");
  assert.equal(located[0].displayModeKey, 2);
  assert.equal(located[0].revealLine, 42);
  assert.equal(located[0].revealColumn, 3);

  const previewAgain = openFileTab(located, htmlFile, { modeHint: "preview" });
  assert.equal(previewAgain.length, 1);
  assert.equal(previewAgain[0].initialDisplayMode, "preview");
  assert.equal(previewAgain[0].displayModeKey, 3);
  assert.equal(previewAgain[0].revealLine, undefined);
});

test("line navigation reapplies source mode when the open tab has no explicit mode hint", () => {
  const existing = [{ ...htmlFile, displayModeKey: 7 }];
  const [located] = openFileTab(existing, htmlFile, { modeHint: "preview", line: 8 });
  assert.equal(located.initialDisplayMode, "source");
  assert.equal(located.displayModeKey, 8);
  assert.equal(located.revealLine, 8);
});

test("inline HTML preview updates a single stable tab while streaming", () => {
  const first = { id: "inline-html:message:24", title: "Dashboard", html: "<h1>Step 1</h1>" };
  const opened = updateInlineHtmlTab([], first, true);
  const refreshed = updateInlineHtmlTab(opened, { ...first, html: "<h1>Step 2</h1>" }, false);
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].inlineHtml, "<h1>Step 2</h1>");

  const reopened = updateInlineHtmlTab(refreshed, first, true);
  assert.equal(reopened.length, 1);
  assert.equal(reopened[0].displayModeKey, 1);
});
test("reopening a file from a new conversation replaces or explicitly clears the source grant", () => {
  const file = { id: "file:/out/data.xlsx", label: "data.xlsx", filePath: "/out/data.xlsx" };
  const opened = openFileTab([], file, { sourceSessionId: "a" });
  const replaced = openFileTab(opened, file, { sourceSessionId: "b" });
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].sourceSessionId, "b");
  assert.equal(openFileTab(replaced, file, { sourceSessionId: null })[0].sourceSessionId, null);
});
