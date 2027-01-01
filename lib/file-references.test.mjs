import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { parseFileReference, resolveFileReferenceTarget, remarkFileReferences, isDeliverableFilePath, isProcessFilePath, FILE_REFERENCE_HREF } = await createJiti(import.meta.url).import("./file-references.ts");

test("source locations preserve Windows drives and relative/absolute line and column metadata", () => {
  assert.deepEqual(parseFileReference("features/voice/PushTalkComponent.ets:236:9"), { path: "features/voice/PushTalkComponent.ets", line: 236, column: 9 });
  assert.deepEqual(resolveFileReferenceTarget("C:\\My Project\\a.ts:12:4", "F:/workspace"), { filePath: "C:/My Project/a.ts", line: 12, column: 4 });
  assert.deepEqual(resolveFileReferenceTarget("D:\\报告 Files\\reply.browser.test.mjs", "F:/workspace"), { filePath: "D:/报告 Files/reply.browser.test.mjs" });
  assert.deepEqual(resolveFileReferenceTarget("src/语音.ets:236", "F:/workspace"), { filePath: "F:/workspace/src/语音.ets", line: 236 });
  assert.deepEqual(resolveFileReferenceTarget("/workspace/src/a.ts#L10C3", "/workspace"), { filePath: "/workspace/src/a.ts", line: 10, column: 3 });
  assert.deepEqual(resolveFileReferenceTarget("file:///C:/project/a.ts:12", "F:/workspace"), { filePath: "C:/project/a.ts", line: 12 });
  assert.deepEqual(resolveFileReferenceTarget("//server/share/a.ts:12:4", "F:/workspace"), { filePath: "//server/share/a.ts", line: 12, column: 4 });
  assert.equal(resolveFileReferenceTarget("../outside.ts:2", "/workspace"), null);
  assert.equal(resolveFileReferenceTarget("src/a.ts:2"), null, "a relative reference needs a known workspace");
  for (const invalid of ["https://example.com/a.ts:3", "javascript:run.ts", "src/a.ts:0", "src/a.ts:999999999999999999", "a.ts\n", "/api/files/a.ts"]) {
    assert.equal(parseFileReference(invalid), null, invalid);
  }
});

test("template names and wildcard paths never become deliverables or partial file links", () => {
  for (const value of ["<target>_ut.zip", "dist/{name}.zip", "dist/*/report.html", "part?.csv", "%3Ctarget%3E_ut.zip"]) {
    assert.equal(parseFileReference(value), null);
    assert.equal(resolveFileReferenceTarget(value, "C:/repo"), null);
    assert.equal(isDeliverableFilePath(value), false);
    const tree = { type: "root", children: [{ type: "inlineCode", value }] };
    remarkFileReferences()(tree);
    assert.equal(tree.children[0].type, "inlineCode");
  }
  const tree = { type: "root", children: [{ type: "text", value: "生成 <target>_ut.zip 和 {name}_ut.zip，查看 calib_coverage/index.html" }] };
  remarkFileReferences()(tree);
  assert.deepEqual(tree.children.filter(n => n.type === "link").map(n => n.title), ["calib_coverage/index.html"]);
});

test("plain Windows source references keep spaces in the absolute path", () => {
  const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "见 C:\\My Project\\src\\a.ts:12:4，再继续。" }] }] };
  remarkFileReferences()(tree);
  const links = tree.children[0].children.filter(node => node.type === "link");
  assert.equal(links.length, 1);
  assert.equal(decodeURIComponent(links[0].url.slice(FILE_REFERENCE_HREF.length)), "C:\\My Project\\src\\a.ts:12:4");
});

test("plain generated file paths preserve Windows spaces and every filename extension", () => {
  for (const [value, expected] of [
    ["文件在 C:\\My Project\\reports\\result.md，请打开。", ["C:\\My Project\\reports\\result.md"]],
    ["见 src/example.browser.test.mjs。", ["src/example.browser.test.mjs"]],
    ["见 C:/My Project/src/example.browser.test.mjs. 再继续。", ["C:/My Project/src/example.browser.test.mjs"]],
    ["见 src/example.test.ts:12:4，再继续。", ["src/example.test.ts:12:4"]],
    ["成果：“绩效自评.PPTX”、【汇总.csv】（附图.png）和《操作手册.pdf》。", ["绩效自评.PPTX", "汇总.csv", "附图.png", "操作手册.pdf"]],
    ["另存为「D:\\Review Files\\绩效自评 v2.pptx」，见附件。", ["D:\\Review Files\\绩效自评 v2.pptx"]],
    ["输出：D:\\Review Files\\绩效自评 (2).pptx、绩效自评（终版）.pdf。", ["D:\\Review Files\\绩效自评 (2).pptx", "绩效自评（终版）.pdf"]],
    ["导出 report.v2.xlsx,chart.svg;data.7z。", ["report.v2.xlsx", "chart.svg", "data.7z"]],
    ["请联系 user@example.ai 或查看 https://example.org/report.pdf、www.example.com/photo.jpg。", []],
    ["网站 claude.ai 和设计文件 assets/poster.ai。", ["assets/poster.ai"]],
    ["详见https://example.com/下载.pdf，附件为 file:///D:/Review/下载.pdf。", ["file:///D:/Review/下载.pdf"]],
    ["只讨论 .pptx、*.csv、.png 和 v1.2.3，没有文件。", []],
  ]) {
    const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value }] }] };
    remarkFileReferences()(tree);
    const references = tree.children[0].children.filter(node => node.type === "link");
    assert.deepEqual(references.map(node => decodeURIComponent(node.url.slice(FILE_REFERENCE_HREF.length))), expected, value);
  }
});

test("classify document and media deliverables separately from source references and launchable files", () => {
  for (const name of [
    "C:\\文件\\报告.Pptx", "data.csv", "book.xlsx", "outline.docx", "note.md", "summary.html", "readme.txt",
    "image.webp", "audio.flac", "video.mp4", "poster.psd", "bundle.7z", "archive.tar.gz",
  ]) assert.equal(isDeliverableFilePath(name), true, name);
  for (const name of [
    "src/foo.ts", "main.py", "settings.json", ".env", "build.ps1", "launch.cmd", "fake.pdf.exe",
    "data.zip:note.txt", "scripts/zip", "docs/.csv", "sample.png/", "data.csv:2",
  ]) assert.equal(isDeliverableFilePath(name), false, name);
});

test("deliverables in inline code and file lists keep their labels without rewriting code examples", () => {
  const inline = { type: "inlineCode", value: "绩效自评 v2.pptx" };
  const source = { type: "code", lang: "python", value: 'save("data.csv")' };
  const tree = { type: "root", children: [inline, { type: "code", lang: "text", value: "汇总.csv\n图表.png" }, source] };
  remarkFileReferences()(tree);
  assert.equal(tree.children[0].type, "link");
  assert.equal(tree.children[0].children[0], inline);
  assert.deepEqual(tree.children[1].children.filter(node => node.type === "link").map(node => node.title), ["汇总.csv", "图表.png"]);
  assert.equal(tree.children[2], source);
});

test("references in prose, inline code and file-list fences become links without rewriting code or URLs", () => {
  const inline = { type: "inlineCode", value: "src/a.ts:8:2" };
  const source = { type: "code", lang: "ts", value: 'const x = "src/a.ts:8";' };
  const tree = { type: "root", children: [{ type: "paragraph", children: [
    { type: "text", value: "逻辑在 features/voice/PushTalkComponent.ets:236，另见 common/corebase/VoiceReportConstNew.ets:216。 https://example.com/a.ts:3 v1.2.3" }, inline,
    { type: "link", url: "C:/My%20Project/a.ts:12:4", children: [{ type: "text", value: "source" }] },
    { type: "link", url: "https://example.com/a.ts", children: [{ type: "text", value: "src/not-a-link.ts" }] },
  ] }, { type: "code", value: "src/a.ts:2\nsrc/b.ets:4" }, source] };
  remarkFileReferences()(tree);
  const links = tree.children[0].children.filter(node => node.type === "link");
  assert.equal(links.length, 5);
  assert.equal(links.filter(node => node.url.startsWith(FILE_REFERENCE_HREF)).length, 4);
  assert.equal(links[2].children[0], inline, "inline-code styling is preserved");
  assert.equal(decodeURIComponent(links[3].url.slice(FILE_REFERENCE_HREF.length)), "C:/My Project/a.ts:12:4");
  assert.equal(links[4].children[0].value, "src/not-a-link.ts", "existing web links are never nested");
  assert.equal(tree.children[1].children.filter(node => node.type === "link").length, 2);
  assert.equal(tree.children[2], source, "source code examples are untouched");
});

test("bare html and htm filenames in assistant replies become clickable file references", () => {
  const inlineHtml = { type: "inlineCode", value: "dashboard.html" };
  const tree = {
    type: "root",
    children: [{
      type: "paragraph",
      children: [
        { type: "text", value: "已生成 report.htm，可直接打开 " },
        inlineHtml,
        { type: "text", value: " 查看。" },
      ],
    }],
  };
  remarkFileReferences()(tree);
  const links = tree.children[0].children.filter(node => node.type === "link");
  assert.deepEqual(
    links.map(node => decodeURIComponent(node.url.slice(FILE_REFERENCE_HREF.length))),
    ["report.htm", "dashboard.html"],
  );
});

test("process and intermediate files are excluded from artifact cards", () => {
  for (const name of [
    "D:/project/.verification/check/screen.png",
    "D:\\project\\.verification\\desktop-e2e\\report.html",
    "/tmp/output.pdf",
    "C:\\Users\\Alice\\AppData\\Local\\Temp\\preview.png",
    "D:/project/.next/trace/summary.txt",
    "D:/project/__pycache__/cache.txt",
    "D:/project/output.tmp",
    "D:/project/build.log",
    "D:/project/report.bak",
  ]) assert.equal(isProcessFilePath(name), true, name);
  for (const name of [
    "D:/project/docs/report.pdf",
    "C:\\Users\\Alice\\Documents\\summary.xlsx",
    "D:/project/output/template.html",
    "D:/project/assets/logo.png",
  ]) assert.equal(isProcessFilePath(name), false, name);
});
