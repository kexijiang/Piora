import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { relativeHtmlAsset } = await jiti.import("./html-assets-client.ts");

test("relative HTML media resolves URL syntax without absolute paths or traversal", () => {
  assert.equal(relativeHtmlAsset("./图%20片/green.png?v=1#icon"), "图 片/green.png");
  assert.equal(relativeHtmlAsset("../icon.png", "https://preview.invalid/local/css/site.css"), "icon.png");
  for (const path of ["", "../secret.png", "%2e%2e/secret.png", "..%2Fsecret.png", "C:/photo.jpg", "//host/x", "/x", "data:image/png,a", "https://example.test/p.png", "bad%GG.png"]) {
    assert.equal(relativeHtmlAsset(path), null, path);
  }
});
const {
  HTML_PREVIEW_SANDBOX,
  buildHtmlDownloadFileName,
  buildInlineHtmlTabId,
  extractHtmlDocumentTitle,
  isHtmlCodeLanguage,
  isStandaloneHtmlArtifact,
  shouldDefaultChatFileToPreview,
} = await jiti.import("./html-preview.ts");

test("keeps iframe preview sandbox isolated from the host origin", () => {
  assert.match(HTML_PREVIEW_SANDBOX, /\ballow-scripts\b/);
  assert.doesNotMatch(HTML_PREVIEW_SANDBOX, /\ballow-same-origin\b/);
});

test("recognizes html/htm code fence languages only", () => {
  assert.equal(isHtmlCodeLanguage("html"), true);
  assert.equal(isHtmlCodeLanguage("HTM"), true);
  assert.equal(isHtmlCodeLanguage("  Html "), true);
  assert.equal(isHtmlCodeLanguage("xhtml"), false);
  assert.equal(isHtmlCodeLanguage("xml"), false);
  assert.equal(isHtmlCodeLanguage("tsx"), false);
  assert.equal(isHtmlCodeLanguage(""), false);
});

test("distinguishes standalone HTML artifacts from short inline examples", () => {
  assert.equal(isStandaloneHtmlArtifact("<!DOCTYPE html><html><body><h1>Report</h1></body></html>"), true);
  assert.equal(isStandaloneHtmlArtifact("<html><head><title>Demo</title></head><body>Hi</body></html>"), true);
  assert.equal(isStandaloneHtmlArtifact("<style>.box{color:red}</style><div class=\"box\">Widget</div>"), true);
  assert.equal(isStandaloneHtmlArtifact("<section>\n  <h2>KPI</h2>\n  <p>100%</p>\n  <button>Refresh</button>\n</section>"), true);

  assert.equal(isStandaloneHtmlArtifact("<button class=\"primary\">Save</button>"), false);
  assert.equal(isStandaloneHtmlArtifact("<span>Hello</span>"), false);
  assert.equal(isStandaloneHtmlArtifact("   "), false);
});

test("extracts and sanitizes document title from title or h1 tags", () => {
  assert.equal(
    extractHtmlDocumentTitle("<!doctype html><html><head><title> Q4 &amp; Annual   Report </title></head><body><h1>Ignored</h1></body></html>"),
    "Q4 & Annual Report",
  );
  assert.equal(
    extractHtmlDocumentTitle("<main><h1><span>Sales</span> Dashboard</h1></main>"),
    "Sales Dashboard",
  );
  assert.equal(extractHtmlDocumentTitle("<div>No heading here</div>"), null);
  const longTitle = extractHtmlDocumentTitle(`<title>${"A".repeat(80)}</title>`);
  assert.ok(longTitle && longTitle.length <= 60 && longTitle.endsWith("…"));
});

test("builds stable tab ids from an assistant source block and code offset", () => {
  assert.equal(buildInlineHtmlTabId("session:entry:text:0", 12), buildInlineHtmlTabId("session:entry:text:0", 12));
  assert.notEqual(buildInlineHtmlTabId("session:entry:text:0", 12), buildInlineHtmlTabId("session:entry:text:0", 48));
  assert.notEqual(buildInlineHtmlTabId("session:entry:text:0", 12), buildInlineHtmlTabId("session:entry:text:1", 12));
});

test("builds safe html download filenames", () => {
  assert.equal(buildHtmlDownloadFileName("Q4 Sales Report"), "Q4-Sales-Report.html");
  assert.equal(buildHtmlDownloadFileName("dashboard.html"), "dashboard.html");
  assert.equal(buildHtmlDownloadFileName("  /:*?<>|  "), "preview.html");
  assert.equal(buildHtmlDownloadFileName("CON"), "preview-CON.html");
  assert.equal(buildHtmlDownloadFileName("季度营收看板"), "季度营收看板.html");
});

test("defaults chat HTML links to preview only when no line location is requested", () => {
  assert.equal(shouldDefaultChatFileToPreview("reports/dashboard.html"), true);
  assert.equal(shouldDefaultChatFileToPreview("C:\\work\\DEMO.HTM"), true);
  assert.equal(shouldDefaultChatFileToPreview("reports/dashboard.html", 42), false);
  assert.equal(shouldDefaultChatFileToPreview("src/App.tsx"), false);
  assert.equal(shouldDefaultChatFileToPreview("README.md"), false);
});
