import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { enLocale } = await jiti.import("./i18n/messages/en.ts");
const { zhCNLocale } = await jiti.import("./i18n/messages/zh-CN.ts");

const REQUIRED_EDITOR_MESSAGES = [
  "fileEditor.externalChangeTitle",
  "fileEditor.externalChangeBody",
  "fileEditor.reloadConfirmTitle",
  "fileEditor.reloadConfirmBody",
  "fileEditor.overwriteConfirmTitle",
  "fileEditor.overwriteConfirmBody",
  "fileEditor.confirmReload",
  "fileEditor.confirmOverwrite",
  "fileEditor.saveFailed",
  "fileEditor.unsaved",
  "fileEditor.cursorPosition",
  "fileEditor.editModeTitle",
  "fileEditor.changeNavigation",
  "fileEditor.previousChange",
  "fileEditor.nextChange",
  "fileEditor.changePosition",
  "fileEditor.changeTotal",
  "fileEditor.noChanges",
  "fileEditor.readOnlyTitle",
  "fileEditor.readOnlyTypeBody",
  "files.openInEditor",
  "files.openPreview",
  "i18n.edit",
];

test("file editor conflict flow has complete English and Chinese messages", () => {
  for (const locale of [enLocale, zhCNLocale]) {
    for (const key of REQUIRED_EDITOR_MESSAGES) {
      assert.equal(typeof locale.messages[key], "string", `${locale.id} is missing ${key}`);
      assert.notEqual(locale.messages[key].trim(), "", `${locale.id} has an empty ${key}`);
    }
  }
});

test("Markdown and delimited tables open in preview while other text files open in the editor and explicit modes remain available", async () => {
  const source = (await Promise.all([
    readFile(new URL("../components/FileViewer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/file-viewer/MediaViewers.tsx", import.meta.url), "utf8"),
  ])).join("\n");
  assert.match(source, /function initialDisplayModeForFile\(filePath: string, modeHint\?: DisplayMode, revealLine\?: number\): DisplayMode/);
  assert.match(source, /const defaultMode = isMarkdownPath\(filePath\) \|\| delimitedFormat\(filePath\) \? "preview" : "edit";/);
  assert.match(source, /if \(modeHint !== "preview"\) return modeHint \?\? defaultMode;/);
  assert.match(source, /if \(revealLine\) return defaultMode;/);
  assert.match(source, /return isMarkdownPath\(filePath\) \|\| isHtmlPath\(filePath\) \? "preview" : defaultMode;/);
  assert.match(source, /initialDisplayModeForFile\(filePath, initialDisplayMode, revealLine\)/);
  assert.match(source, /setDisplayMode\(initialDisplayModeForFile\(filePath, initialDisplayModeRef\.current, revealLineRef\.current\)\)/);
  assert.match(source, /setDisplayMode\(initialDisplayMode\)/);
  assert.match(source, /setDisplayMode\("edit"\)/);
  assert.doesNotMatch(source, /data\?\.language === "markdown"[\s\S]{0,160}setDisplayMode\("preview"\)/);
  assert.match(source, /readOnly \? \[\] : \["edit" as const\]\),\s*"source",/);
  assert.match(source, /editorStyles\.editModeButton/);
  assert.match(source, /<ReadOnlyNotice \/>/);
});

test("file editor conflict decisions stay inside the application UI", async () => {
  const source = (await Promise.all([
    readFile(new URL("../components/FileViewer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/file-viewer/FileConflictBanner.tsx", import.meta.url), "utf8"),
  ])).join("\n");
  assert.doesNotMatch(source, /window\.confirm\s*\(/);
  assert.match(source, /(?:setConflictDecision|onSetConflictDecision)\("reload"\)/);
  assert.match(source, /(?:setConflictDecision|onSetConflictDecision)\("overwrite"\)/);
});
